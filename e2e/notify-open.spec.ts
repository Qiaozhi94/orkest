/**
 * F020 `[TEST]` T105（AC-004 / AC-001）—— 点开回到要处理的地方，以及重启不重投。
 *
 * - 三个入口（页内提示、桌面通知、收件箱条目）都打开对应任务与 Room 并定位到派工（`data-focused`），该条记已读；
 * - 任务已关闭：收件箱条目照样打开该任务（只读，输入框换成只读条），并提示「该事项已处理或不再可操作」，不打开到别处；
 * - 记录先写后投、重启不重投：投递并确认显示之后，先**读盘**确认记录（去向 + 送达确认）已落盘，再重启宿主（SIGTERM，
 *   `dsh.restart`）——同一次出现（失败提醒持久在 Attention 里）不产生第二条记录、不再投递，路由日志里也只有一行；10 分钟内的
 *   普通重启照常投递新出现；
 * - 停机超过 10 分钟（停机期间插件不在、心跳改到 11 分钟前）后启动：停机期间新出现的只记基线（不投递、不计未读、照常需处理）。
 *
 * 后补轨（实现之后补写，首跑即绿）。执行：`pnpm run build:core-service && pnpm run build:notify && pnpm run build:client && DSH_HOME=$(mktemp -d) ORKEST_E2E=1 node --test e2e/notify-open.spec.ts`
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { Page } from 'playwright'

import { SKIP, useEnv } from './support/orkest.ts'
import {
  closePagesAfterEach, answerAll, clickNotice, closeTaskDirect, fullCombo, inboxRows, installNotifyEnv, notifyRecords, ofDispatch, openInbox, rewindHeartbeat, routeLines,
  sendDirect, setFocus, waitNotices, waitNotifyReady, waitRecords,
} from './support/notify.ts'
import type { NotifyPageOptions } from './support/notify.ts'
import { createTaskDirect } from './support/remote.ts'

const env = useEnv({ notify: true })
closePagesAfterEach(env)

async function openPage(options: NotifyPageOptions = {}): Promise<Page> {
  const page = await env.current.open({ beforeGoto: p => installNotifyEnv(p, options) })
  await waitNotifyReady(page)
  return page
}

/** 已打开该任务的 Room 并定位到派工。 */
async function assertOpened(page: Page, goal: string, dispatchId: string): Promise<void> {
  await page.locator(`[data-task-title]:has-text("${goal.slice(0, 12)}")`).waitFor({ timeout: 15_000 })
  await page.locator(`[data-dispatch-row="${dispatchId}"][data-focused="true"]`).waitFor({ timeout: 15_000 })
}

test('T105 三个入口：页内提示、桌面通知、收件箱条目都打开对应任务与 Room 并定位到派工，记已读', { skip: SKIP }, async () => {
  const page = await openPage({ permission: 'granted' })
  const root = env.current.dsh.root
  const combo = await fullCombo(page)
  const made: { goal: string; roomId: string; dispatchId: string; id: string }[] = []
  const make = async (goal: string): Promise<(typeof made)[number]> => {
    const { room } = await createTaskDirect(page, goal)
    const sent = await sendDirect(page, room.room_id, '[approval] 等你', { comboRef: combo })
    const [rec] = await waitRecords(root, ofDispatch(sent.dispatchId))
    const m = { goal, roomId: room.room_id, dispatchId: sent.dispatchId, id: rec?.id ?? '' }
    made.push(m)
    return m
  }

  const viaToast = await make('T105 从页内提示打开')
  await page.locator(`[data-ntf-toast-open="${viaToast.id}"]`).click()
  await assertOpened(page, viaToast.goal, viaToast.dispatchId)
  await waitRecords(root, r => r.id === viaToast.id && r.read_via === 'open')

  await setFocus(page, false)
  const viaDesktop = await make('T105 从桌面通知打开')
  await waitNotices(page, 1)
  await clickNotice(page, 0)
  await assertOpened(page, viaDesktop.goal, viaDesktop.dispatchId)
  await waitRecords(root, r => r.id === viaDesktop.id && r.read_via === 'open')

  const viaInbox = await make('T105 从收件箱打开')
  await page.locator(`[data-ntf-toast-close="${viaInbox.id}"]`).click() // 关掉提示：不改未读
  assert.equal((await notifyRecords(root)).find(r => r.id === viaInbox.id)?.read_at, undefined, '关闭提示不算阅读')
  await openInbox(page)
  await page.locator(`[data-ntf-open="${viaInbox.id}"]`).click()
  await page.locator('[data-ntf-inbox]').waitFor({ state: 'detached' })
  await assertOpened(page, viaInbox.goal, viaInbox.dispatchId)
  await waitRecords(root, r => r.id === viaInbox.id && r.read_via === 'open')
  for (const m of made) await answerAll(page, m.roomId)
  await page.close()
})

test('T105 目标任务已关闭：收件箱条目打开该任务（只读）并说明「该事项已处理或不再可操作」，不打开到别处', { skip: SKIP }, async () => {
  const page = await openPage()
  const root = env.current.dsh.root
  const goal = 'T105 已关闭的任务'
  const { task, room } = await createTaskDirect(page, goal)
  const sent = await sendDirect(page, room.room_id, '[fail] 这次会失败', { comboRef: await fullCombo(page) })
  const [rec] = await waitRecords(root, ofDispatch(sent.dispatchId))
  await closeTaskDirect(page, task.task_id)
  await waitRecords(root, r => r.id === rec?.id && r.closed_at !== undefined) // BUG-20261031004：任务关闭后这条不再「需处理」，记录能被清理
  assert.ok((await inboxRows(page)).some(r => r.id === rec?.id), '收件箱里有这条')
  await page.locator(`[data-ntf-open="${rec?.id ?? ''}"]`).click()
  await page.locator(`[data-task-title]:has-text("${goal.slice(0, 12)}")`).waitFor({ timeout: 15_000 })
  await page.locator('[data-composer-lock]').waitFor({ timeout: 15_000 })
  assert.match(await page.locator('[data-ntf-notice]').innerText(), /该事项已处理或不再可操作/)
  assert.equal(await page.locator(`[data-dispatch-row="${sent.dispatchId}"]`).count(), 1, '打开的就是这次派工所在的 Room')
  await waitRecords(root, r => r.id === rec?.id && r.read_via === 'open')
  await page.close()
})

test('T105 记录落盘后重启宿主：同一次出现不再记录、不再投递；10 分钟内的普通重启照常投递新出现', { skip: SKIP, timeout: 180_000 }, async () => {
  let page = await openPage()
  const root = env.current.dsh.root
  const combo = await fullCombo(page)
  const { room } = await createTaskDirect(page, 'T105 重启不重投')
  const sent = await sendDirect(page, room.room_id, '[fail] 失败提醒在重启前后一直在', { comboRef: combo })
  // 「记录已写」= 盘上已有这条记录，且带去向与页面的送达确认（per-record 原子写，读到即落盘）。
  const [rec] = await waitRecords(root, r => ofDispatch(sent.dispatchId)(r) && r.ack_result === 'shown')
  assert.equal(rec?.delivery, 'in_app')
  const occurrence = `failed:${sent.dispatchId}#1`
  assert.equal(routeLines(env.current.dsh.log()).filter(l => l.occurrence === occurrence).length, 1)
  await page.close()

  await env.current.dsh.restart()
  page = await openPage()
  await page.waitForTimeout(3000) // 给新进程的 Watcher 走完启动对账与第一拍
  const after = (await notifyRecords(root)).filter(ofDispatch(sent.dispatchId))
  assert.equal(after.length, 1, '同一次出现跨重启仍是一条记录')
  assert.equal(after[0]?.closed_at, undefined, '仍需处理')
  assert.equal(after[0]?.ack_result, 'shown', '已有的送达确认不被重启对账覆盖')
  assert.equal(routeLines(env.current.dsh.log()).filter(l => l.occurrence === occurrence).length, 1, '重启后没有再判定 / 投递')
  assert.equal(await page.locator('[data-ntf-toast]').count(), 0, '重启后页面不补弹')

  const { room: room2 } = await createTaskDirect(page, 'T105 重启后的新出现')
  const fresh = await sendDirect(page, room2.room_id, '[fail] 重启后新失败', { comboRef: combo })
  const [rec2] = await waitRecords(root, ofDispatch(fresh.dispatchId))
  assert.equal(rec2?.delivery, 'in_app', '普通重启（10 分钟内）不走基线')
  await page.locator(`[data-ntf-toast="${rec2?.id ?? ''}"]`).waitFor({ timeout: 10_000 })
  await page.close()
})

test('T105 停机超过 10 分钟后启动：停机期间新出现的提醒只记基线（不投递、不计未读、照常需处理），已有的出现不重记', { skip: SKIP, timeout: 180_000 }, async () => {
  const dsh = env.current.dsh
  const root = dsh.root
  const before = await notifyRecords(root)
  await dsh.setNotify(false)
  await dsh.restart()
  let page = await env.current.open()
  const { room } = await createTaskDirect(page, 'T105 停机期间出现的失败')
  const sent = await sendDirect(page, room.room_id, '[fail] 插件不在时失败', { comboRef: await fullCombo(page) })
  await page.locator(`[data-task-row]`).first().waitFor()
  await page.waitForTimeout(1500) // 让失败落进 Core 记录
  await page.close()
  await dsh.setNotify(true)
  await dsh.restart(() => rewindHeartbeat(root, 11 * 60_000))
  page = await openPage()
  const [rec] = await waitRecords(root, ofDispatch(sent.dispatchId))
  assert.equal(rec?.delivery, 'baseline')
  assert.equal(await page.locator('[data-ntf-toast]').count(), 0, '基线不投递')
  const row = (await inboxRows(page)).find(r => r.id === rec?.id)
  assert.deepEqual([row?.read, row?.needs], [true, true], '基线在列：没有未读标记、照常需处理')
  const now = await notifyRecords(root)
  for (const old of before.filter(r => r.closed_at === undefined)) {
    assert.equal(now.filter(r => r.source_key === old.source_key).length, before.filter(r => r.source_key === old.source_key).length, `${old.source_key}：未结束的出现不重记`)
  }
  await page.close()
})
