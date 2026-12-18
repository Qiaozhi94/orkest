/**
 * F020 `[TEST]` T103（US-003，AC-005 / AC-006）—— 收件箱：「没看过」与「还要处理」分开算。
 *
 * 四条通知凑齐未读 × 需处理四种组合（点开未处理 / 在别处处理未点开 / 都没有 / 都有），之后经页面刷新、宿主同端口重启
 * （页面开着重连）、标签页后台恢复，未读与需处理都不变；「全部标为已读」只清未读、不改需处理。三态：新库为空态；宿主停着时
 * 收件箱流失败 → 失败态带原因与「重试」，重试会重新订阅（停着时再失败），宿主回来后恢复列表。
 *
 * 用执行失败的提醒（持久在 Core 记录里，跨宿主重启仍是同一次出现；审批提醒随成员进程丢失而结束，不适合验重启），「在别处处理」
 * = 直调「知道了」（acknowledgeFailure）。页面不聚焦、未授权桌面通知 → 判定表第 5 条「可见页面，页内」，四条失败提醒都投递到本页、不点开就保持未读。造提醒与「在别处处理」
 * 都经 Web 网关直调（`support/notify.ts`）。后补轨（实现之后补写，首跑即绿）。
 *
 * 执行：`pnpm run build:core-service && pnpm run build:notify && pnpm run build:client && DSH_HOME=$(mktemp -d) ORKEST_E2E=1 node --test e2e/notify-inbox.spec.ts`
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { Page } from 'playwright'

import { SKIP, useEnv } from './support/orkest.ts'
import {
  closePagesAfterEach, acknowledgeFailure, fullCombo, inboxRows, installNotifyEnv, notifyRecords, ofDispatch, openInbox, sendDirect, setFocus, setVisible, unreadOnBell,
  waitNotifyReady, waitRecords,
} from './support/notify.ts'
import type { InboxRowState } from './support/notify.ts'
import { createTaskDirect } from './support/remote.ts'

const env = useEnv({ notify: true })
closePagesAfterEach(env)

/** 记下收件箱出现过的状态（加载中是过渡态，事后查不到）。 */
async function recordInboxStates(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const seen: string[] = []
    ;(globalThis as { __ntfInboxStates?: string[] }).__ntfInboxStates = seen
    new MutationObserver(() => {
      const v = document.querySelector('[data-ntf-inbox]')?.getAttribute('data-ntf-inbox')
      if (v !== undefined && v !== null && seen.at(-1) !== v) seen.push(v)
    }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-ntf-inbox'] })
  })
}
const inboxStates = (page: Page): Promise<string[]> => page.evaluate(() => [...((globalThis as { __ntfInboxStates?: string[] }).__ntfInboxStates ?? [])])

const combos = (rows: readonly InboxRowState[], ids: readonly string[]): string[] =>
  ids.map(id => rows.find(r => r.id === id)).map(r => (r === undefined ? 'missing' : `${r.read ? 'read' : 'unread'}+${r.needs ? 'needs' : 'done'}`))

test('T103 收件箱：未读 × 需处理四种组合；刷新、宿主重启重连、后台恢复后都不变；全部标为已读不改需处理；空 / 加载中 / 失败可重试', { skip: SKIP, timeout: 240_000 }, async () => {
  const opts = { permission: 'default' as const }
  const page = await env.current.open({ beforeGoto: async p => { await installNotifyEnv(p, opts); await recordInboxStates(p) } })
  await waitNotifyReady(page)
  const root = env.current.dsh.root

  // 空态（新库）。加载中态在下面的「重试」里观察（收件箱流的首项早于弹层打开时，弹层直接是空态）
  await openInbox(page)
  await page.locator('[data-ntf-inbox="empty"]').waitFor({ timeout: 10_000 })
  assert.equal((await page.locator('[data-ntf-inbox]').boundingBox())?.width, 416, 'F056 桌面收件箱净宽')
  assert.match(await page.locator('[data-ntf-inbox]').innerText(), /暂无通知/)
  await page.keyboard.press('Escape')
  await setFocus(page, false) // 页面可见但不聚焦、未授权桌面 → 第 5 条：页内（可见页面）

  const combo = await fullCombo(page)
  const ids: Record<'untouched' | 'opened' | 'handled' | 'both', string> = { untouched: '', opened: '', handled: '', both: '' }
  const dispatches: Record<string, string> = {}
  for (const key of ['untouched', 'opened', 'handled', 'both'] as const) {
    const { room } = await createTaskDirect(page, `T103 ${key}`)
    const sent = await sendDirect(page, room.room_id, `[fail] ${key}`, { comboRef: combo })
    dispatches[key] = sent.dispatchId
    const [rec] = await waitRecords(root, ofDispatch(sent.dispatchId))
    assert.equal(rec?.delivery, 'in_app', `${key}：${rec?.delivery_reason ?? ''}`)
    ids[key] = rec?.id ?? ''
  }
  // 点开但不处理 → 已读 + 需处理（经收件箱条目打开）
  await openInbox(page)
  await page.locator(`[data-ntf-open="${ids.opened}"]`).click()
  await waitRecords(root, r => r.id === ids.opened && r.read_via === 'open')
  // 在别处（直调）处理、从未看过 → 未读 + 不需处理
  await acknowledgeFailure(page, dispatches.handled as string)
  // 先标已读再处理 → 已读 + 不需处理
  await openInbox(page)
  await page.locator(`[data-ntf-mark="${ids.both}"]`).click()
  await waitRecords(root, r => r.id === ids.both && r.read_via === 'mark')
  await acknowledgeFailure(page, dispatches.both as string)
  await waitRecords(root, r => (r.id === ids.handled || r.id === ids.both) && r.closed_at !== undefined, 2)

  const order = [ids.untouched, ids.opened, ids.handled, ids.both]
  const expected = ['unread+needs', 'read+needs', 'unread+done', 'read+done']
  const check = async (when: string): Promise<void> => {
    await page.waitForFunction(() => document.querySelectorAll('[data-ntf-row]').length >= 4, undefined, { timeout: 15_000 }).catch(() => undefined)
    const rows = await inboxRows(page)
    assert.deepEqual(combos(rows, order), expected, `${when}：四种组合`)
    assert.equal(await unreadOnBell(page), 2, `${when}：入口未读数`)
    const untouched = rows.find(r => r.id === ids.untouched)
    assert.match(untouched?.text ?? '', /未读/, '未读有文字记号（不只靠颜色，UX-003）')
    assert.match(untouched?.text ?? '', /需处理/, '需处理是文字标签')
    assert.doesNotMatch(rows.find(r => r.id === ids.both)?.text ?? '', /需处理/)
  }
  await check('初次')

  // 页面刷新（重新渲染、重新订阅）
  await page.reload()
  await page.click('[data-rail-item="task"]', { timeout: 30_000 })
  await waitNotifyReady(page)
  await check('刷新后')

  // 宿主重启、页面开着重连；停着时收件箱流失败 → 失败态 + 重试（重试即重新订阅，宿主仍停着就再失败）
  await openInbox(page)
  await env.current.dsh.restart(async () => {
    await page.locator('[data-ntf-inbox="error"]').waitFor({ timeout: 20_000 })
    assert.match(await page.locator('[data-ntf-inbox]').innerText(), /通知读取失败/)
    const before = (await inboxStates(page)).length
    await page.locator('[data-ntf-retry]').click()
    await page.locator('[data-ntf-inbox="error"]').waitFor({ timeout: 20_000 })
    const after = (await inboxStates(page)).slice(before)
    assert.deepEqual(after.slice(0, 1), ['loading'], `重试重新订阅：${after.join(',')}`)
  }, { samePort: true })
  if (await page.locator('[data-ntf-retry]').count() > 0) await page.locator('[data-ntf-retry]').click()
  await page.locator('[data-ntf-inbox="ready"]').waitFor({ timeout: 40_000 })
  await check('宿主重启、页面重连后')

  // 标签页进后台再回来
  await setVisible(page, false)
  await page.waitForTimeout(1000)
  await setVisible(page, true)
  await setFocus(page, true)
  await check('后台恢复后')
  const disk = await notifyRecords(root)
  assert.deepEqual(order.map(id => disk.find(r => r.id === id)?.read_at === undefined), [true, false, true, false], '盘上的阅读时间同样未变')

  // 全部标为已读：未读清零，需处理不变
  await openInbox(page)
  await page.click('[data-ntf-filter="unread"]')
  assert.equal(await page.locator('[data-ntf-row][data-ntf-read="true"]').count(), 0)
  assert.equal(await page.locator('[data-ntf-row]').count(), 2)
  await page.click('[data-ntf-filter="needs"]')
  assert.equal(await page.locator('[data-ntf-row][data-ntf-needs="false"]').count(), 0)
  assert.equal(await page.locator('[data-ntf-row]').count(), 2)
  await page.click('[data-ntf-filter="all"]')
  await page.locator('[data-ntf-mark-all]').click()
  await page.waitForFunction(() => document.querySelector('[data-ntf-bell]')?.getAttribute('data-ntf-unread') === '0', undefined, { timeout: 10_000 })
  const rows = await inboxRows(page)
  assert.deepEqual(combos(rows, order), ['read+needs', 'read+needs', 'read+done', 'read+done'])
  assert.equal(await page.locator('[data-ntf-mark-all]').getAttribute('aria-disabled'), 'true')
  await page.locator('[data-ntf-inbox] .notice-feed h3').first().waitFor()
  await page.locator('[data-ntf-settings]').click()
  await page.locator('[data-settings-notify="ready"]').waitFor({ timeout: 10_000 })
  assert.equal(await page.locator('[data-ntf-inbox]').count(), 0)
  await page.close()
})
