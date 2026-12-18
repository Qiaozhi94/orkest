/**
 * F020 `[TEST]` T101（US-001）/ T102（US-002）—— 在场感知路由的旅程：不在前台时收到桌面通知、点开回到派工；在场时不重复打扰。
 *
 * 真实 dsh（隔离 `DSH_HOME`、随机端口）+ 真实 Core + 通知插件 + 替身执行器（`[approval]` / `[approval-twice]` 发起审批）。
 * 页面的可见性、焦点、墙钟与 `Notification` 换成测试可控的替身（`support/notify.ts` 文件头写了为什么与局限）；提醒经 Web 网关
 * 直调造出，不让「发消息」的点击改掉页面的活动时刻。路由结论同时对照三处：页面上看到的（桌面通知替身 / 页内提示）、
 * 盘上的通知记录（去向、已读）、插件的路由日志行（TR-001）。
 *
 * 后补轨（实现之后补写，首跑即绿）；变异验证结果随交付回报给主线，由主线回写 tasks T101 / T102。
 *
 * 执行：`pnpm run build:core-service && pnpm run build:notify && pnpm run build:client && DSH_HOME=$(mktemp -d) ORKEST_E2E=1 node --test e2e/notify-presence.spec.ts`
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { Page } from 'playwright'

import { resumeTaskRoomDraft, SKIP, useEnv } from './support/orkest.ts'
import {
  CLOCK_SKEW_MS, closePagesAfterEach, answerAll, clickNotice, desktopNotices, envCounters, fullCombo, idleFor, inboxRows, installNotifyEnv, ofDispatch, openNewTask, routeLines,
  sendDirect, setFocus, setVisible, waitDispatch, waitNotices, waitNotifyReady, waitRecords,
} from './support/notify.ts'
import type { NotifyPageOptions } from './support/notify.ts'
import { createTaskDirect } from './support/remote.ts'

const env = useEnv({ notify: true })
closePagesAfterEach(env)

async function openPage(options: NotifyPageOptions): Promise<Page> {
  const page = await env.current.open({ beforeGoto: p => installNotifyEnv(p, options) })
  await waitNotifyReady(page)
  return page
}

/** 桌面通知正文只许是这几句之一（最简模式），不得带指令、回答、工具名与参数。 */
function assertMinimal(body: string, goal: string): void {
  assert.match(body, /^有一条审批等待你处理(（另有 \d+ 条）)?$/, `正文最小化：${body}`)
  for (const leak of [goal, 'rm -rf', 'build/', 'Bash', 'command', '已执行', 'e2e-full']) assert.ok(!body.includes(leak), `正文不得含「${leak}」：${body}`)
}

test('T101 窗口失焦：替身成员审批 → 一条桌面通知（标题 Orkest、正文最小化、tag 按 Room、renotify:false）；点开 → 回前台、打开 Room 定位到该派工、记已读', { skip: SKIP }, async () => {
  const page = await openPage({ permission: 'granted' })
  const goal = 'T101 失焦审批：清理 build 目录的那位'
  const { task, room } = await createTaskDirect(page, goal)
  await setFocus(page, false) // 页面仍可见，窗口失焦（用户切去了编辑器）
  const sent = await sendDirect(page, room.room_id, '[approval] 删掉 build/ 再重建', { comboRef: await fullCombo(page) })
  const [notice] = await waitNotices(page, 1)
  assert.ok(notice !== undefined)
  assert.equal(notice.title, 'Orkest')
  assertMinimal(notice.body, goal)
  assert.equal(notice.tag, `orkest-room-${room.room_id}`)
  assert.equal(notice.renotify, false, '同 tag 静默替换，不再次提醒')
  assert.equal(await page.locator('[data-ntf-toast]').count(), 0, '失焦走桌面，不弹页内提示')
  const [rec] = await waitRecords(env.current.dsh.root, ofDispatch(sent.dispatchId))
  assert.equal(rec?.delivery, 'desktop')
  assert.equal(rec?.read_at, undefined, '投递了但没点开：未读')
  assert.ok(routeLines(env.current.dsh.log()).some(l => l.delivery === 'desktop' && l.occurrence === `waiting_approval:${sent.dispatchId}#1`), 'TR-001 路由日志行')

  await clickNotice(page, 0)
  assert.equal((await envCounters(page)).focusCalls, 1, '点击先把窗口带回前台')
  await page.locator(`[data-task-title]:has-text("${goal.slice(0, 12)}")`).waitFor({ timeout: 15_000 })
  await page.locator(`[data-dispatch-row="${sent.dispatchId}"][data-focused="true"]`).waitFor({ timeout: 15_000 })
  assert.equal((await desktopNotices(page))[0]?.closed, true, '点开后关掉该通知')
  await waitRecords(env.current.dsh.root, r => ofDispatch(sent.dispatchId)(r) && r.read_via === 'open')
  const rows = await inboxRows(page)
  const row = rows.find(r => r.id === rec?.id)
  assert.equal(row?.read, true, '点开即已读')
  assert.equal(row?.needs, true, '还没审批：仍需处理')
  assert.equal(task.task_id.length > 0, true)
  await answerAll(page, room.room_id)
  await page.close()
})

test('T101 标签页隐藏：同样走桌面通知（正文最小化），不出页内提示', { skip: SKIP }, async () => {
  const page = await openPage({ permission: 'granted' })
  const goal = 'T101 隐藏标签页时的审批'
  const { room } = await createTaskDirect(page, goal)
  await setVisible(page, false)
  const sent = await sendDirect(page, room.room_id, '[approval] 清理', { comboRef: await fullCombo(page) })
  const [notice] = await waitNotices(page, 1)
  assertMinimal(notice?.body ?? '', goal)
  const [rec] = await waitRecords(env.current.dsh.root, ofDispatch(sent.dispatchId))
  assert.equal(rec?.delivery, 'desktop')
  assert.match(rec?.delivery_reason ?? '', /没有页面聚焦，桌面/)
  await setVisible(page, true)
  assert.equal(await page.locator('[data-ntf-toast]').count(), 0)
  await answerAll(page, room.room_id)
  await page.close()
})

test('T101 同一派工第二次审批再收到一条；同 Room 60 秒内三次 → 同 tag 静默替换（renotify:false）、写明「另有 n 条」；点开最后一条 → 三次都已读', { skip: SKIP }, async () => {
  const page = await openPage({ permission: 'granted' })
  const goal = 'T101 冷却合并'
  const { room } = await createTaskDirect(page, goal)
  await setFocus(page, false)
  const root = env.current.dsh.root
  // `[approval-twice-paced]` 两次审批间隔 1.5 秒：测的是「两次出现之间有可见间隔」时第二次照样通知。50ms 以内的连发会被 Core
  // `changes()` 的合并节拍并成同一次出现——那是 design §9 记下的残余风险，不在本条覆盖范围。
  const first = await sendDirect(page, room.room_id, '[approval-twice-paced] 先看状态再推送', { comboRef: await fullCombo(page) })
  await waitNotices(page, 1)
  await answerAll(page, room.room_id) // 第一次审批处理掉 → 该派工随即第二次进入「等待你审批」
  const notices2 = await waitNotices(page, 2)
  const sameDispatch = await waitRecords(root, ofDispatch(first.dispatchId), 2)
  assert.deepEqual(sameDispatch.map(r => [r.source_key, r.seq]), [[`waiting_approval:${first.dispatchId}`, 1], [`waiting_approval:${first.dispatchId}`, 2]],
    '同一派工的两次审批是两次出现、两条记录')
  assert.ok(sameDispatch[0]?.closed_at !== undefined, '第一次出现已结束')
  assert.match(notices2[1]?.body ?? '', /^有一条审批等待你处理（另有 1 条）$/)
  await answerAll(page, room.room_id)
  await waitDispatch(page, room.room_id, first.dispatchId, 'settled') // 这一轮跑完才能给同一位成员再派
  const second = await sendDirect(page, room.room_id, '[approval] 再清一次', { participantId: first.participantId })
  const notices = await waitNotices(page, 3)
  const head = sameDispatch[0]
  const [third] = await waitRecords(root, ofDispatch(second.dispatchId))
  assert.equal(sameDispatch[1]?.merged_into, head?.id, '第二条并入头条')
  assert.equal(third?.merged_into, head?.id, '第三条并入头条')
  assert.ok([sameDispatch[1], third].every(r => /冷却合并/.test(r?.delivery_reason ?? '')))
  assert.equal(new Set(notices.map(n => n.tag)).size, 1, '三次同一个 tag（系统按 tag 只保留一条）')
  assert.ok(notices.every(n => n.renotify === false && n.title === 'Orkest'))
  assert.match(notices[2]?.body ?? '', /^有一条审批等待你处理（另有 2 条）$/)
  assert.equal(await page.locator('[data-ntf-toast]').count(), 0)

  await clickNotice(page, 2)
  await page.locator(`[data-dispatch-row="${second.dispatchId}"][data-focused="true"]`).waitFor({ timeout: 15_000 })
  const read = await waitRecords(root, r => r.room_id === room.room_id && r.read_via === 'open', 3)
  assert.deepEqual(read.map(r => r.id).sort(), [head?.id, sameDispatch[1]?.id, third?.id].sort(), '点开合并后的通知：被合并的各次出现都记已读')
  await answerAll(page, room.room_id)
  await page.close()
})

test('T102 聚焦并正看着 Room A：A 的提醒不弹提示、不发桌面、记已读仍需处理；B 的提醒出页内提示（不发桌面），点开打开 B 并定位', { skip: SKIP }, async () => {
  // 浏览器时钟慢 10 分钟（CODE-003）：刚操作过的页面照样算活跃——宿主不拿浏览器墙钟与自己的时钟比。
  const page = await openPage({ permission: 'granted', clockOffsetMs: -CLOCK_SKEW_MS })
  const root = env.current.dsh.root
  const { roomId: roomA } = await openNewTask(page, 'T102 正在看的任务 A') // 经界面点开 A 的 Room：页面聚焦、活跃、正显示 A
  const combo = await fullCombo(page)
  const a = await sendDirect(page, roomA, '[approval] A 的审批', { comboRef: combo })
  const [recA] = await waitRecords(root, ofDispatch(a.dispatchId))
  assert.equal(recA?.delivery, 'viewing')
  assert.equal(recA?.read_via, 'viewing', '正在查看：写入即已读')
  await page.locator('[data-approval-card]').first().waitFor({ timeout: 15_000 })
  await page.waitForTimeout(1000)
  assert.equal(await page.locator('[data-ntf-toast]').count(), 0, '正看着的 Room 不弹页内提示')
  assert.equal((await desktopNotices(page)).length, 0, '也不发桌面通知')
  const rowA = (await inboxRows(page)).find(r => r.id === recA?.id)
  assert.deepEqual([rowA?.read, rowA?.needs], [true, true], '已读、仍需处理')
  await page.keyboard.press('Escape')

  const goalB = 'T102 另一个任务 B'
  const { room: roomB } = await createTaskDirect(page, goalB)
  const b = await sendDirect(page, roomB.room_id, '[approval] B 的审批', { comboRef: combo })
  const [recB] = await waitRecords(root, ofDispatch(b.dispatchId))
  assert.equal(recB?.delivery, 'in_app')
  assert.match(recB?.delivery_reason ?? '', /有页面聚焦，页内/)
  const toast = page.locator(`[data-ntf-toast="${recB?.id ?? ''}"]`)
  await toast.waitFor({ timeout: 10_000 })
  assert.match(await toast.innerText(), new RegExp(`${goalB}[\\s\\S]*等待审批`))
  assert.equal((await desktopNotices(page)).length, 0, '有页面聚焦：不发桌面通知')
  await waitRecords(root, r => r.id === recB?.id && r.ack_result === 'shown')
  await toast.locator('[data-ntf-toast-open]').click()
  await page.locator(`[data-dispatch-row="${b.dispatchId}"][data-focused="true"]`).waitFor({ timeout: 15_000 })
  await waitRecords(root, r => r.id === recB?.id && r.read_via === 'open')
  await answerAll(page, roomA)
  await answerAll(page, roomB.room_id)
  await page.close()
})

test('T102 / F020-CODE-001 选中任务 A 却停在概览 tab：A 的提醒不算「正在查看」——页内提示且未读（不得假已读）', { skip: SKIP }, async () => {
  const page = await openPage({ permission: 'granted' })
  const root = env.current.dsh.root
  const { roomId } = await openNewTask(page, 'CODE-001 停在概览的任务')
  const combo = await fullCombo(page)
  await page.locator('[role="tab"][data-tab="overview"]').click() // 选中项仍是 A 的 Room，但主区换成了概览
  await page.locator('[role="tab"][data-tab="overview"][aria-selected="true"]').waitFor({ timeout: 10_000 })
  await page.waitForTimeout(1000) // 在场状态一变即上报：等它落到宿主
  const sent = await sendDirect(page, roomId, '[approval] 停在概览时来的审批', { comboRef: combo })
  const [rec] = await waitRecords(root, ofDispatch(sent.dispatchId))
  assert.equal(rec?.delivery, 'in_app', '概览 tab 没有显示该 Room 的时间线：不算正在查看')
  assert.match(rec?.delivery_reason ?? '', /有页面聚焦，页内/)
  assert.equal(rec?.read_at, undefined, '未读：没看到就不能记已读')
  const toast = page.locator(`[data-ntf-toast="${rec?.id ?? ''}"]`)
  await toast.waitFor({ timeout: 10_000 })
  assert.equal((await desktopNotices(page)).length, 0, '有页面聚焦：不发桌面通知')
  const row = (await inboxRows(page)).find(r => r.id === rec?.id)
  assert.deepEqual([row?.read, row?.needs], [false, true], '未读、需处理')
  await page.keyboard.press('Escape')
  await answerAll(page, roomId)
  await page.close()
})

test('F020-CODE-001 / 008 任务 A 里开着「＋ 新会话」草稿：A 的提醒给页内提示且未读；点开 → 收起草稿、回到 A 的会话并定位派工', { skip: SKIP }, async () => {
  const page = await openPage({ permission: 'granted' })
  const root = env.current.dsh.root
  const { roomId } = await openNewTask(page, 'CODE-008 开着草稿的任务')
  const combo = await fullCombo(page)
  await resumeTaskRoomDraft(page) // 主区换成新会话草稿，选中项仍是 A 的 Room
  await page.locator('[data-room-draft-note]').waitFor({ timeout: 10_000 })
  await page.waitForTimeout(1000) // 在场状态一变即上报：等它落到宿主
  const sent = await sendDirect(page, roomId, '[approval] 开着草稿时来的审批', { comboRef: combo })
  const [rec] = await waitRecords(root, ofDispatch(sent.dispatchId))
  assert.equal(rec?.delivery, 'in_app', '草稿开着：主区不是该 Room，不算正在查看')
  assert.equal(rec?.read_at, undefined)
  const toast = page.locator(`[data-ntf-toast="${rec?.id ?? ''}"]`)
  await toast.waitFor({ timeout: 10_000 })
  await toast.locator('[data-ntf-toast-open]').click()
  await page.locator(`[data-dispatch-row="${sent.dispatchId}"][data-focused="true"]`).waitFor({ timeout: 15_000 })
  assert.equal(await page.locator('[data-room-draft-note]').count(), 0, '草稿已收起')
  await waitRecords(root, r => r.id === rec?.id && r.read_via === 'open')
  await answerAll(page, roomId)
  await page.close()
})

test('T102 聚焦但闲置超过 3 分钟：正看着的 Room 的提醒也给页内提示且未读；提示在恢复操作后才开始计时淡出', { skip: SKIP }, async () => {
  // 浏览器时钟快 10 分钟（CODE-003：旧实现把未来的操作时刻夹回宿主「现在」，闲置页一直算活跃）；点开 Room 之后闲置 4 分钟
  // （页面时钟前跳、立即报一次在场，support/notify.ts 的 idleFor）。
  const page = await openPage({ permission: 'granted', clockOffsetMs: CLOCK_SKEW_MS })
  const root = env.current.dsh.root
  const { roomId } = await openNewTask(page, 'T102 闲置时的提醒')
  await idleFor(page)
  const sent = await sendDirect(page, roomId, '[approval] 离开座位时来的审批', { comboRef: await fullCombo(page) })
  const [rec] = await waitRecords(root, ofDispatch(sent.dispatchId))
  assert.equal(rec?.delivery, 'in_app', '闲置：不算「正在查看」')
  const toast = page.locator(`[data-ntf-toast="${rec?.id ?? ''}"]`)
  await toast.waitFor({ timeout: 10_000 })
  // 计时状态在下一拍（250ms）才按闲置判定刷新；判定之前不计时，所以这里等它变成 idle。
  await page.waitForFunction(id => document.querySelector(`[data-ntf-toast="${id}"]`)?.getAttribute('data-ntf-toast-timer') === 'idle', rec?.id, { timeout: 3_000 })
  await page.waitForTimeout(9_000) // 超过 8 秒的显示时长：闲置不计时，提示还在
  assert.equal(await toast.count(), 1, '闲置期间不淡出')
  await page.mouse.move(700, 420, { steps: 3 }) // 用户回来了（避开右下角提示，免得悬停暂停）
  await page.waitForFunction(id => document.querySelector(`[data-ntf-toast="${id}"]`)?.getAttribute('data-ntf-toast-timer') === 'running', rec?.id, { timeout: 5_000 })
  await toast.waitFor({ state: 'detached', timeout: 12_000 })
  const [after] = await waitRecords(root, ofDispatch(sent.dispatchId))
  assert.equal(after?.read_at, undefined, '提示淡出不算阅读：仍未读')
  await answerAll(page, roomId)
  await page.close()
})

test('T102 两个页面同时开着（一个聚焦、一个在后台）：只有聚焦页出提示，后台页不出提示也不发桌面；都失焦后也只有一个页面发桌面通知', { skip: SKIP }, async () => {
  const front = await openPage({ permission: 'granted' })
  const back = await openPage({ permission: 'granted' })
  await setVisible(back, false)
  const root = env.current.dsh.root
  const { room } = await createTaskDirect(front, 'T102 双页面')
  const combo = await fullCombo(front)
  const one = await sendDirect(front, room.room_id, '[approval] 第一条', { comboRef: combo })
  const [rec] = await waitRecords(root, ofDispatch(one.dispatchId))
  assert.equal(rec?.delivery, 'in_app')
  await front.locator(`[data-ntf-toast="${rec?.id ?? ''}"]`).waitFor({ timeout: 10_000 })
  await back.waitForTimeout(1000)
  assert.equal(await back.locator('[data-ntf-toast]').count(), 0, '后台页不出提示')
  assert.equal((await desktopNotices(back)).length + (await desktopNotices(front)).length, 0, '两页都不发桌面通知')
  await answerAll(front, room.room_id)

  await setFocus(front, false)
  const { room: room2 } = await createTaskDirect(front, 'T102 双页面都失焦')
  const two = await sendDirect(front, room2.room_id, '[approval] 第二条', { comboRef: combo })
  const [rec2] = await waitRecords(root, ofDispatch(two.dispatchId))
  assert.equal(rec2?.delivery, 'desktop', `${rec2?.delivery_reason ?? ''}；front=${JSON.stringify(await front.evaluate(() => [document.hasFocus(), document.visibilityState]))} back=${JSON.stringify(await back.evaluate(() => [document.hasFocus(), document.visibilityState]))}`)
  await front.waitForTimeout(1500)
  assert.equal((await desktopNotices(front)).length + (await desktopNotices(back)).length, 1, '同一次出现只在一个页面发桌面通知')
  assert.equal(await front.locator(`[data-ntf-toast="${rec2?.id ?? ''}"]`).count() + await back.locator('[data-ntf-toast]').count(), 0, '桌面投递不同时出页内提示')
  await answerAll(front, room2.room_id)
  await front.close()
  await back.close()
})
