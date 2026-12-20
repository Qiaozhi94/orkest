/**
 * F020 `[TEST]` T104（US-004，AC-008，连带 AC-007 附标题模式）—— 自己决定收哪些、用哪种方式。
 *
 * - 类型开关：插件行配置 `kinds.problem = false`（经用例补丁写进本行 `config:`，与 dsh settings 写入的是同一处）→ 执行失败的
 *   提醒不投递、不进收件箱、不计未读，路由日志记「类型已关闭」；同一页面上没关的类型（审批）照常页内提示。
 * - 授权只由用户手势触发：页面加载、提醒到达都不调用 `requestPermission`，只在通知入口点「允许桌面通知」时调用一次，结果即时
 *   反映在入口的渠道状态行，并随在场上报到宿主（此后失焦即走桌面通知）；宿主已预授权照实显示可用、不再请求。
 * - 不可用的三种原因（被拒 / 不支持 / 非安全上下文）各有说明，且不给「允许」按钮。
 * - `desktopDetail = 'title'`：桌面正文附任务标题，只取首行、不超过 40 字（第二行起与第 41 字起都不出现）。
 * - 关掉桌面通知（改配置后重启）：失焦且已授权的页面也只给页内提示，状态行写明「已在设置里关闭」。
 *
 * 不可用原因用替身覆盖 `Notification` / `isSecureContext`（`support/notify.ts`）。「授权结果即时反映在设置里」的设置半边是
 * dsh 设置表单（本插件只提供 Config schema，不在设置里显示授权状态），本旅程只验入口一侧。后补轨（实现之后补写，首跑即绿）。
 *
 * 执行：`pnpm run build:core-service && pnpm run build:notify && pnpm run build:client && DSH_HOME=$(mktemp -d) ORKEST_E2E=1 node --test e2e/notify-settings.spec.ts`
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'

import type { Page } from 'playwright'

import { SKIP, useEnv } from './support/orkest.ts'
import {
  closePagesAfterEach, answerAll, envCounters, fullCombo, inboxRows, installNotifyEnv, ofDispatch, openInbox, routeLines, sendDirect, setFocus,
  unreadOnBell, waitNotices, waitNotifyReady, waitRecords,
} from './support/notify.ts'
import type { NotifyPageOptions } from './support/notify.ts'
import { createTaskDirect } from './support/remote.ts'

const env = useEnv({ notify: true, notifyConfig: { kinds: { problem: false }, desktopDetail: 'title' } })
closePagesAfterEach(env)

async function openPage(options: NotifyPageOptions = {}): Promise<Page> {
  const page = await env.current.open({ beforeGoto: p => installNotifyEnv(p, options) })
  await waitNotifyReady(page)
  return page
}

async function channelOf(page: Page): Promise<{ state: string; text: string; canAllow: boolean }> {
  await openInbox(page)
  const line = page.locator('[data-ntf-inbox] [data-ntf-channel]')
  return { state: await line.getAttribute('data-ntf-channel') ?? '', text: await line.innerText(), canAllow: await line.locator('[data-ntf-allow]').count() === 1 }
}

test('T104 类型关闭：失败提醒不投递、不进收件箱、不计未读；没关的类型照常', { skip: SKIP }, async () => {
  const page = await openPage()
  const root = env.current.dsh.root
  const combo = await fullCombo(page)
  const { room } = await createTaskDirect(page, 'T104 关掉的类型')
  const failed = await sendDirect(page, room.room_id, '[fail] 失败一次', { comboRef: combo })
  const [rec] = await waitRecords(root, ofDispatch(failed.dispatchId))
  assert.equal(rec?.delivery, 'disabled')
  assert.equal(rec?.read_at, undefined)
  // 记录落盘后，日志还要经宿主子进程的输出管道抵达测试。
  const occurrence = `failed:${failed.dispatchId}#1`
  const logged = () => routeLines(env.current.dsh.log()).some(l => l.occurrence === occurrence && l.delivery === 'disabled')
  const deadline = Date.now() + 5_000
  while (!logged() && Date.now() < deadline) await delay(50)
  assert.ok(logged(), `5 秒内未收到 ${occurrence} 的 disabled 路由日志`)
  const { room: room2 } = await createTaskDirect(page, 'T104 没关的类型')
  const approval = await sendDirect(page, room2.room_id, '[approval] 审批照常', { comboRef: combo })
  const [rec2] = await waitRecords(root, ofDispatch(approval.dispatchId))
  await page.locator(`[data-ntf-toast="${rec2?.id ?? ''}"]`).waitFor({ timeout: 10_000 })
  assert.equal(await page.locator(`[data-ntf-toast="${rec?.id ?? ''}"]`).count(), 0, '关掉的类型不弹')
  const rows = await inboxRows(page)
  assert.equal(rows.some(r => r.id === rec?.id), false, '关掉的类型不进收件箱')
  assert.equal(rows.some(r => r.id === rec2?.id), true)
  assert.equal(await unreadOnBell(page), 1, '只计没关的那一条')
  await answerAll(page, room2.room_id)
  await page.close()
})

test('T104 授权只由点击「允许桌面通知」发起：加载与提醒到达都不请求；点后状态行即时可用，失焦即走桌面（附标题：只取首行、≤40 字）', { skip: SKIP }, async () => {
  const page = await openPage({ permission: 'default', requestResult: 'granted' })
  const root = env.current.dsh.root
  const combo = await fullCombo(page)
  const { room } = await createTaskDirect(page, 'T104 授权前')
  await sendDirect(page, room.room_id, '[approval] 授权前的提醒', { comboRef: combo })
  await page.locator('[data-ntf-toast]').first().waitFor({ timeout: 10_000 })
  assert.equal((await envCounters(page)).requests, 0, '没点按钮之前从未请求授权')
  const before = await channelOf(page)
  assert.deepEqual([before.state, before.canAllow], ['default', true])
  assert.match(before.text, /桌面通知还没授权/)
  await page.locator('[data-ntf-allow]').click()
  await page.locator('[data-ntf-inbox] [data-ntf-channel="granted"]').waitFor({ timeout: 5_000 })
  assert.equal((await envCounters(page)).requests, 1)
  const after = await channelOf(page)
  assert.deepEqual([after.canAllow], [false])
  assert.match(after.text, /桌面通知可用/)
  await page.keyboard.press('Escape')

  await setFocus(page, false)
  const first = '标题模式：这一行很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长超出四十字的部分'
  const { room: room2 } = await createTaskDirect(page, `${first}\n第二行是指令正文 rm -rf secret`)
  const sent = await sendDirect(page, room2.room_id, '[approval] 授权后的提醒', { comboRef: combo })
  const [notice] = await waitNotices(page, 1)
  const [rec] = await waitRecords(root, ofDispatch(sent.dispatchId))
  assert.equal(rec?.delivery, 'desktop', '授权随在场上报到宿主')
  assert.equal(notice?.body, `有一条审批等待你处理 · ${[...first].slice(0, 39).join('')}…`)
  assert.ok(!(notice?.body ?? '').includes('第二行') && !(notice?.body ?? '').includes('rm -rf'), '首行以外的内容不出现')
  assert.equal((await envCounters(page)).requests, 1, '之后也不再请求')
  await answerAll(page, room.room_id)
  await answerAll(page, room2.room_id)
  await page.close()
})

test('T104 宿主已预授权：照实显示可用、不请求；被拒 / 不支持 / 非安全上下文各写明原因、不给「允许」', { skip: SKIP }, async () => {
  const cases: { opts: NotifyPageOptions; state: string; text: RegExp }[] = [
    { opts: { permission: 'granted' }, state: 'granted', text: /桌面通知可用/ },
    { opts: { permission: 'denied' }, state: 'denied', text: /桌面通知不可用：浏览器拒绝了授权/ },
    { opts: { supported: false }, state: 'unsupported', text: /桌面通知不可用：这个浏览器不支持桌面通知/ },
    { opts: { secure: false, permission: 'default' }, state: 'insecure', text: /桌面通知不可用：当前地址不是安全上下文/ },
  ]
  for (const c of cases) {
    const page = await openPage(c.opts)
    const line = await channelOf(page)
    assert.equal(line.state, c.state, JSON.stringify(c.opts))
    assert.match(line.text, c.text)
    assert.equal(line.canAllow, false, `${c.state}：不给「允许」`)
    if (c.opts.supported !== false) assert.equal((await envCounters(page)).requests, 0)
    await page.close()
  }
  // 拒绝发生在点击里：结果即时写进状态行
  const page = await openPage({ permission: 'default', requestResult: 'denied' })
  await openInbox(page)
  await page.locator('[data-ntf-allow]').click()
  await page.locator('[data-ntf-inbox] [data-ntf-channel="denied"]').waitFor({ timeout: 5_000 })
  assert.equal((await envCounters(page)).requests, 1)
  await page.close()
})

test('T104 关掉桌面通知（改配置后重启）：失焦且已授权也只给可见页面页内提示，状态行写明已关闭', { skip: SKIP, timeout: 120_000 }, async () => {
  await env.current.dsh.setNotifyConfig({ desktop: false })
  await env.current.dsh.restart()
  const page = await openPage({ permission: 'granted' })
  const root = env.current.dsh.root
  const line = await channelOf(page)
  assert.equal(line.state, 'off')
  assert.match(line.text, /桌面通知已在设置里关闭/)
  await page.keyboard.press('Escape')
  await setFocus(page, false)
  const { room } = await createTaskDirect(page, 'T104 桌面关闭')
  const sent = await sendDirect(page, room.room_id, '[approval] 桌面关了', { comboRef: await fullCombo(page) })
  const [rec] = await waitRecords(root, ofDispatch(sent.dispatchId))
  assert.equal(rec?.delivery, 'in_app')
  await page.locator(`[data-ntf-toast="${rec?.id ?? ''}"]`).waitFor({ timeout: 10_000 })
  assert.equal((await page.evaluate(() => (globalThis as unknown as { __ntfEnv: { notices: unknown[] } }).__ntfEnv.notices.length)), 0)
  await answerAll(page, room.room_id)
  await page.close()
})
