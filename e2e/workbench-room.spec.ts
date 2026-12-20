/**
 * F056 Phase 1 · T012 (`AC-006`, `AC-007`, `AC-008`, `AC-009`) —— 交错回复、运行中追加、同名实例、草稿隔离与并发待答失败基线。
 *
 * 覆盖：
 * 1. 会话无轮次标题/编号，成员回复头按执行显示状态、耗时与秒级时间；A 运行中单独指派 B 再追加给 A，刷新后追加仅在 A 对应回复后各出现一次，底部输入框固定不移位；
 * 2. 同一成员不同实例可辨认、显式新开与续派、跨 Room 草稿零交集、原键改投触发 `idempotency_conflict`、丢回执原样重试返回原派工；
 * 3. 单行横排审批入口（桌面与窄窗），只筛选 B 仍可从统一审批列表打开 A、B 两人请求且默认零选中；
 * 4. 双窗口并发让带固定 F016 发现材料的推荐失效：正文保留、失效提示出现、零写入，显式移除或重选后重新预览并获唯一回执。
 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'

import { FULL, LIMITED, sendVia, waitTerminal } from './support/evidence.ts'
import { mention, newTask, send, SKIP, useEnv } from './support/orkest.ts'
import { callRemote, startTaskRoom } from './support/remote.ts'
import { createDualProjectFixture, F056_SELECTORS, seedEvidenceAndVersionsFixture, triggerApprovalPair, waitActionInboxApprovals } from './support/workbench-f056.ts'

const env = useEnv({ evidence: true, artifact: true })
const cleanups: (() => void)[] = []
after(() => { for (const fn of cleanups) fn() })

test('T012-1 (AC-007): 无轮次标题、A 运行中改派 B 并追加给 A、刷新后追加仅跟在 A 回复后且底部输入框不移位', { skip: SKIP }, async () => {
  const page = await env.current.open()
  const fx = await createDualProjectFixture(page, 't012-1')
  cleanups.push(() => { fx.cleanup() })
  await page.locator(`[data-task-row="${fx.taskA.taskId}"]`).click()

  // 启动 A（e2e-full）保持运行态（可接收两次追加），同时单独指派 B（e2e-limited）完成一轮
  const dispatchA = await sendVia(page, fx.taskA.roomId, { body: '[hold:2] 成员 A 长任务', comboRef: FULL, mode: 'implement' })
  const dispatchB = await sendVia(page, fx.taskA.roomId, { body: '[no-hold] 成员 B 独立任务', comboRef: LIMITED, mode: 'implement' })
  assert.equal((await waitTerminal(page, fx.taskA.roomId, dispatchB)).state, 'settled')

  // 无轮次标题/编号，底部输入区固定，回复头展示状态/耗时/秒级时间
  const timelineText = await page.locator('[data-room-timeline]').innerText()
  assert.doesNotMatch(timelineText, /第\s*\d+\s*轮|轮次汇总/u, '会话不得展示轮次编号或轮次汇总')
  await page.locator(F056_SELECTORS.composerFixed).waitFor({ timeout: 10_000 })
  await page.locator(F056_SELECTORS.memberReplyHeader).first().waitFor({ timeout: 10_000 })
  // 原稿预览与真实宿主必须挂载同一套会话视图。动作仍由宿主控制器提供。
  const transcript = page.locator('[data-room-view="RoomConversation"]')
  for (const part of ['MessageStamp', 'SendIdentity', 'UserBubble', 'ReplyRow', 'MemberReply', 'ProcessButton']) {
    await transcript.locator(`[data-room-view="${part}"]`).first().waitFor()
  }
  await page.locator('[data-room-view="RoomCompose"] [data-room-view="ComposeTools"]').waitFor()
  const timeText = (await page.locator(F056_SELECTORS.memberReplyTime).first().textContent()) ?? ''
  assert.match(timeText, /\d{2}:\d{2}:\d{2}/u, '回复时间必须精确到秒')

  // 只有底部成员选择器负责追加。选择 A 后仍要绑定 A 当前这次执行。
  assert.equal(await page.locator('[data-member-steer-pick]').count(), 0)
  const chooseA = async () => {
    const recipient = page.getByRole('button', { name: '选择成员', exact: true })
    await recipient.click()
    await page.getByRole('menuitem', { name: /full-model/u }).click({ timeout: 5000 })
    assert.match(await recipient.innerText(), /追加给 full-model/u)
  }
  await chooseA()
  await page.locator(`[data-dispatch-row="${dispatchB}"] .reply-action`).click()
  assert.match(await page.locator('[data-draft-quote]').innerText(), /limited-model/u)
  assert.match(await page.getByRole('button', { name: '选择成员', exact: true }).innerText(), /追加给 full-model/u)
  await page.fill('[data-orkest-composer-input]', '追加给 A 的第一条指令')
  await page.locator('[data-send][data-room-view="RoomSend"]:enabled').waitFor({ timeout: 10000 })
  await page.click('[data-send]')
  await page.waitForFunction(sel => document.querySelectorAll(sel).length >= 1, `[data-dispatch-row="${dispatchA}"] ${F056_SELECTORS.steerFollowup}`, { timeout: 10_000 })
  await chooseA()
  await page.fill('[data-orkest-composer-input]', '追加给 A 的第二条指令')
  await page.click('[data-send]')
  await waitTerminal(page, fx.taskA.roomId, dispatchA)

  // F056-CODE-030：刷新后先等目标 Room 的两个派工行与追加节点渲染就绪，再对照服务端投影核对消息 ID、顺序与 delivered 状态
  await page.reload()
  await page.waitForSelector('[data-orkest-workbench]')
  await page.locator(`[data-task-row="${fx.taskA.taskId}"]`).click()
  await page.locator(`[data-dispatch-row="${dispatchA}"]`).waitFor({ timeout: 15_000 })
  await page.locator(`[data-dispatch-row="${dispatchB}"]`).waitFor({ timeout: 15_000 })
  const serverView = await callRemote<{ steerFollowups?: readonly { operationId: string; dispatchId: string; messageId: string; body: string; status: string }[] }>(page, 'orkestProjection/roomView', { input: { roomId: fx.taskA.roomId } })
  const serverFollowups = (serverView.steerFollowups ?? []).filter(f => f.dispatchId === dispatchA)
  assert.equal(serverFollowups.length, 2, '服务端投影须记录两条属于 A 的追加指令')
  assert.deepEqual(serverFollowups.map(f => f.status), ['delivered', 'delivered'], '两条追加指令须为 delivered 状态')
  await page.waitForFunction(sel => document.querySelectorAll(sel).length >= 2, `[data-dispatch-row="${dispatchA}"] ${F056_SELECTORS.steerFollowup}`, { timeout: 15_000 })
  const followupsUnderA = page.locator(`[data-dispatch-row="${dispatchA}"] ${F056_SELECTORS.steerFollowup}`)
  assert.equal(await followupsUnderA.count(), 2, '两条追加指令须紧跟 A 对应回复且不重不漏')
  assert.deepEqual(
    await followupsUnderA.evaluateAll(els => els.map(e => ({ messageId: e.getAttribute('data-message'), status: e.getAttribute('data-steer-status') }))),
    serverFollowups.map(f => ({ messageId: f.messageId, status: f.status })),
    'DOM 挂载顺序、消息 ID 与状态须与服务端一致',
  )
  assert.equal(await followupsUnderA.locator('.bubble.followup').count(), 2)
  assert.deepEqual(await followupsUnderA.locator('.send-identity .sender-avatar').allInnerTexts(), ['G', 'G'])
  for (const stamp of await followupsUnderA.locator('.sent-stamp').allInnerTexts()) assert.equal(stamp.match(/\d\d:\d\d:\d\d/gu)?.length, 1)
  assert.equal(await followupsUnderA.locator('.quote').count(), 1)
  const filter = page.locator('[data-room-member-filter] button[aria-expanded]').last()
  await filter.click()
  await page.locator('[data-member-filter-option]').filter({ hasText: 'full-model' }).first().click()
  assert.equal(await page.locator('[data-dispatch-row]').count(), 1)
  await followupsUnderA.first().locator('.quote button').click()
  await page.locator(`[data-dispatch-row="${dispatchB}"][data-link-highlight]:focus`).waitFor({ timeout: 5000 })
  const texts = await followupsUnderA.allInnerTexts()
  assert.match(texts[0]!, /追加给 A 的第一条指令/u)
  assert.match(texts[1]!, /追加给 A 的第二条指令/u)
  assert.equal(await page.locator(`[data-dispatch-row="${dispatchB}"] ${F056_SELECTORS.steerFollowup}`).count(), 0, 'A 的追加指令不得误落到 B 回复下')
  await page.close()
})

test('T012-2 (AC-008): 跨 Room 草稿隔离、预览确认目标与实例、同键改投冲突被拒', { skip: SKIP }, async () => {
  const page = await env.current.open()
  const fx = await createDualProjectFixture(page, 't012-2')
  cleanups.push(() => { fx.cleanup() })
  const room2 = await startTaskRoom(page, fx.taskA.taskId, '第二个会话用于草稿隔离测试')

  await page.locator(`[data-task-row="${fx.taskA.taskId}"]`).click()
  await page.fill('[data-orkest-composer-input]', 'Room-1 专属草稿')

  // 切到同一任务的第二个 Room：输入不同草稿，再切回 Room-1 两者无交集
  await page.locator(`[data-room-pick="${room2}"]`).click()
  assert.equal(await page.locator('[data-orkest-composer-input]').inputValue(), '', '切到新 Room 不得带入旧 Room 草稿')
  await page.fill('[data-orkest-composer-input]', 'Room-2 专属草稿')
  await page.locator(`[data-room-pick="${fx.taskA.roomId}"]`).click()
  assert.equal(await page.locator('[data-orkest-composer-input]').inputValue(), 'Room-1 专属草稿')

  // 幂等意图校验：同一 clientMessageId 改换收件目标必须返回 idempotency_conflict
  const sharedKey = randomUUID()
  const first = await callRemote<{ ok: boolean; dispatches?: readonly { dispatch_id: string }[] }>(page, 'orkestDispatch/send', {
    input: { roomId: fx.taskA.roomId, clientMessageId: sharedKey, body: '原样首派', mentions: [{ comboRef: FULL }], mode: 'discuss' },
  })
  assert.equal(first.ok, true)
  const retrySame = await callRemote<{ ok: boolean; dispatches?: readonly { dispatch_id: string }[] }>(page, 'orkestDispatch/send', {
    input: { roomId: fx.taskA.roomId, clientMessageId: sharedKey, body: '原样首派', mentions: [{ comboRef: FULL }], mode: 'discuss' },
  })
  assert.equal(retrySame.ok, true)
  assert.equal(retrySame.dispatches?.[0]?.dispatch_id, first.dispatches?.[0]?.dispatch_id, '丢回执原样重试必须返回原派工')

  const mutated = await callRemote<{ ok: boolean; code?: string }>(page, 'orkestDispatch/send', {
    input: { roomId: fx.taskA.roomId, clientMessageId: sharedKey, body: '原样首派', mentions: [{ comboRef: LIMITED }], mode: 'discuss' },
  })
  assert.equal(mutated.ok, false)
  assert.equal(mutated.code, 'idempotency_conflict', '复用原键改换收件目标必须以 idempotency_conflict 拒绝')
  await page.close()
})

test('T012-3 (AC-009): 单行横排审批入口、单成员筛选下仍可打开全部审批且默认零选中', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, 'T012-单行横排审批任务')
  await send(page, '[approval-pair] 并发审批测试', ['c:e2e-full'])

  const bar = page.locator(F056_SELECTORS.approvalBar)
  await bar.waitFor({ timeout: 15_000 })
  await page.locator('[data-task-row][aria-current="true"] [aria-label="2 项待处理"]').waitFor()
  for (const vp of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(vp)
    const box = await bar.boundingBox()
    assert.match(await bar.locator(F056_SELECTORS.approvalBarOpen).innerText(), /2 项待审批/u)
    assert.equal(await bar.getAttribute('data-room-view'), 'PendingLine')
    assert.equal(await bar.locator('.approval-chip[data-room-view="ApprovalChip"]').count(), 2)
    assert.ok(await bar.evaluate(el => el.scrollWidth <= el.clientWidth), '只有摘要列表可以横滚，入口和批量按钮留在视口内')
    assert.ok(box !== null && box.height <= 48, `${String(vp.width)}px 下审批入口必须保持单行横排，实际高 ${String(box?.height)}px`)
  }

  const disclosures = page.locator('[data-approval-disclosure]')
  await disclosures.nth(1).waitFor()
  assert.equal(await page.locator('[data-approval-disclosure][open]').count(), 0)
  const second = bar.locator('.approval-chip').nth(1)
  await second.click()
  const focused = page.locator('[data-approval-unified-item] input:focus')
  await focused.waitFor()
  assert.equal(await focused.evaluate(el => el.closest('[data-approval-unified-item]')?.getAttribute('data-approval-unified-item')),
    await disclosures.nth(1).evaluate(el => el.closest('[data-approval-card]')?.getAttribute('data-request-id')))
  assert.equal(await page.locator('[data-approval-unified-item] input:checked').count(), 0)
  await page.keyboard.press('Escape')
  await page.locator(F056_SELECTORS.approvalUnifiedList).waitFor({ state: 'hidden' })
  assert.ok(await second.evaluate(el => el === document.activeElement))
  // 打开统一待审批列表：展示全部请求且默认不勾选任何条目
  await page.click(F056_SELECTORS.approvalBarOpen)
  const list = page.locator(F056_SELECTORS.approvalUnifiedList)
  await list.waitFor({ timeout: 10_000 })
  assert.equal(await list.locator('input[type="checkbox"]:checked').count(), 0, '统一待审批列表默认不得自动勾选')
  await page.close()
})

test('T012-4 (AC-006, AC-009): 双窗口使固定 F016 发现推荐失效后保留正文与提示、零写入，显式移除后重新预览发送', { skip: SKIP }, async () => {
  const pageA = await env.current.open()
  const fx = await createDualProjectFixture(pageA, 't012-4')
  cleanups.push(() => { fx.cleanup() })
  await seedEvidenceAndVersionsFixture(pageA, fx.taskA.taskId, fx.taskA.roomId)

  await pageA.locator(`[data-task-row="${fx.taskA.taskId}"]`).click()
  await pageA.click(F056_SELECTORS.taskTab('acceptance'))
  await pageA.locator('[data-finding-send-brief]').first().click()
  await pageA.fill('[data-orkest-composer-input]', '带发现摘要的已编辑修复草稿')

  // 窗口 B 将该发现标记关闭，使窗口 A 绑定的固定材料失效
  const pageB = await env.current.open()
  await pageB.locator(`[data-task-row="${fx.taskA.taskId}"]`).click()
  await pageB.click(F056_SELECTORS.taskTab('acceptance'))
  const findings = await callRemote<{ findings: readonly { items: readonly { id: string }[] }[] }>(pageB, 'orkestEvidence/view', { input: { taskId: fx.taskA.taskId } })
  const findingList = findings.findings.flatMap(g => g.items)
  assert.ok(findingList.length > 0)
  const beforeRace = await callRemote<{ messages: unknown[]; dispatches: { state: string }[] }>(pageA, 'orkestProjection/roomView', { input: { roomId: fx.taskA.roomId } })
  let closed = false
  await pageA.route('**/api/orkestEvidence/view', async route => {
    if (!route.request().postData()?.includes('f056-check-')) return route.continue()
    const response = await route.fetch()
    await callRemote(pageB, 'orkestEvidence/resolveFinding', { input: { findingId: findingList[0]!.id, requestId: randomUUID(), note: '双窗口并发关闭' } })
    await route.fulfill({ response })
    closed = true
  })
  await pageA.locator('[data-orkest-composer-input]').press('Enter')
  await pageA.getByText(/固定来源已变化/u).first().waitFor({ timeout: 8000 })
  assert.equal(closed, true)
  await pageA.unroute('**/api/orkestEvidence/view')

  // 窗口 A 保留正文并显示失效来源提示，期间点击发送或按 Enter 均零写入，显式移除失效来源后重新预览发送且不携带已关闭发现
  await pageA.locator(F056_SELECTORS.composerInvalidSourceBanner).waitFor({ timeout: 10_000 })
  assert.equal(await pageA.locator('[data-orkest-composer-input]').inputValue(), '带发现摘要的已编辑修复草稿')
  assert.equal(await pageA.locator('[data-send]').isDisabled(), true, '固定材料失效期间禁止提交')
  const beforeInvalid = await callRemote<{ messages: readonly unknown[]; dispatches: readonly { dispatch_id: string; state: string; finding_brief?: unknown }[] }>(pageA, 'orkestProjection/roomView', { input: { roomId: fx.taskA.roomId } })
  assert.equal(beforeInvalid.messages.length, beforeRace.messages.length)
  assert.deepEqual(beforeInvalid.dispatches.map(d => d.state), beforeRace.dispatches.map(d => d.state))
  await pageA.locator('[data-orkest-composer-input]').press('Enter')
  await pageA.waitForTimeout(400)
  const afterEnter = await callRemote<{ messages: readonly unknown[]; dispatches: readonly { dispatch_id: string; state: string; finding_brief?: unknown }[] }>(pageA, 'orkestProjection/roomView', { input: { roomId: fx.taskA.roomId } })
  assert.equal(afterEnter.messages.length, beforeInvalid.messages.length, 'F056-CODE-002：固定材料失效期间按 Enter 不得写入消息')
  assert.equal(await pageA.locator('[data-orkest-composer-input]').inputValue(), '带发现摘要的已编辑修复草稿', '按 Enter 被阻断后不得清空原正文')

  await pageA.click(F056_SELECTORS.composerRemoveInvalidSource)
  assert.equal(await pageA.locator('[data-orkest-composer-input]').inputValue(), '带发现摘要的已编辑修复草稿', '移除失效来源不得丢失用户正文')
  const beforeCleanSend = afterEnter.dispatches.filter(d => d.state !== 'proposed').length
  await pageA.click('[data-send]')
  await pageA.waitForFunction(expected => document.querySelectorAll('[data-dispatch-row]').length > expected, beforeCleanSend, { timeout: 15_000 })
  const afterCleanSend = await callRemote<{ dispatches: readonly { dispatch_id: string; state: string; finding_brief?: unknown }[] }>(pageA, 'orkestProjection/roomView', { input: { roomId: fx.taskA.roomId } })
  const latestClean = afterCleanSend.dispatches.filter(d => d.state !== 'proposed').at(-1)!
  assert.equal(latestClean.finding_brief, undefined, 'F056-CODE-003：移除失效来源后新派工绝不得携带已关闭的 finding_brief')
  await waitTerminal(pageA, fx.taskA.roomId, latestClean.dispatch_id)

  await triggerApprovalPair(pageA, fx.taskB.roomId, '收尾检查')
  await waitActionInboxApprovals(pageA, fx.taskB.roomId, 1)
  await pageB.close()
  await pageA.close()
})

test('F056-CODE-027 独立会话手选后刷新，任务预览与回执一致，显式目标优先', { skip: SKIP }, async () => {
  const page = await env.current.open()
  const fx = await createDualProjectFixture(page, 'combo')
  cleanups.push(() => fx.cleanup())
  const { roomId, taskId } = fx.taskA
  const first = await sendVia(page, roomId, { body: '原成员', mode: 'discuss', comboRef: FULL })
  await waitTerminal(page, roomId, first)
  await page.click(F056_SELECTORS.railItem('session'))
  await page.click(`[data-thread-row="${fx.soloRoomA}"]`)
  await mention(page, 'c:e2e-limited')
  await page.waitForFunction(() => Object.keys(localStorage).some(k => k.startsWith('orkest:existing-work-combo:') && localStorage.getItem(k)?.startsWith('e2e-limited')))
  await page.reload()
  await page.click(F056_SELECTORS.railItem('task'))
  await page.click(`[data-task-row="${taskId}"]`)
  const picker = page.locator('[data-mention-picker]')
  await picker.filter({ hasText: /limited/iu }).waitFor({ timeout: 8000 })
  await page.click('[data-context-settings]')
  assert.match(await page.locator('[data-dispatch-panel] header').innerText(), /limited/iu)
  await page.click('[data-dispatch-panel-close]')
  await send(page, '使用上次手选', [])
  await page.locator('[data-dispatch-row]').nth(1).waitFor({ timeout: 10000 })
  const view = await callRemote<{ dispatches: { instruction: string; combo_snapshot: { combo_ref: string } }[] }>(page, 'orkestProjection/roomView', { input: { roomId } })
  assert.equal(view.dispatches.find(d => d.instruction === '使用上次手选')?.combo_snapshot.combo_ref, LIMITED)
  await page.click(F056_SELECTORS.railItem('session'))
  await page.click(`[data-thread-row="${fx.soloRoomA}"]`)
  await mention(page, 'p:')
  await page.click(F056_SELECTORS.railItem('task'))
  await page.click(`[data-task-row="${taskId}"]`)
  await page.locator('[data-mention-picker]').filter({ hasText: /full/iu }).waitFor({ timeout: 8000 })
  // 任务手选后切回独立会话，先前显式选中的成员必须仍在。
  await page.click('[data-mention-picker]')
  await page.locator('[data-mention-option^="p:"]').filter({ hasText: /limited/iu }).first().click()
  await page.click(F056_SELECTORS.railItem('session'))
  await page.click(`[data-thread-row="${fx.soloRoomA}"]`)
  assert.match(await page.locator('[data-mention-chip]').first().innerText(), /full/iu)
  await page.evaluate(() => {
    const key = Object.keys(localStorage).find(k => k.startsWith('orkest:existing-work-combo:'))!
    localStorage.setItem(key + '-other-profile', localStorage.getItem(key)!)
    localStorage.removeItem(key)
  })
  await page.reload()
  await page.click(F056_SELECTORS.railItem('task'))
  await page.click(`[data-task-row="${taskId}"]`)
  await page.click('[data-context-settings]')
  assert.match(await page.locator('[data-dispatch-panel] header').innerText(), /full/iu)
  await page.close()
})

test('F056-CODE-002 双窗只关闭推荐补附的一条，原绑定仍有效也不能发送', { skip: SKIP }, async () => {
  const a = await env.current.open()
  const b = await env.current.open()
  const fx = await createDualProjectFixture(a, 'extra-finding')
  cleanups.push(() => fx.cleanup())
  const { taskId, roomId } = fx.taskA
  const impl = await sendVia(a, roomId, { body: '交付', comboRef: FULL, mode: 'implement' })
  await waitTerminal(a, roomId, impl)
  const review = await sendVia(b, roomId, {
    body: '[finding:输入] [finding:输出]', comboRef: LIMITED, mode: 'verify', subjectDispatchId: impl, comboInstanceId: 'new',
  })
  assert.equal((await waitTerminal(b, roomId, review)).state, 'settled')
  // 派工已结算后，Evidence 仍可能在逐条写入这轮检视的发现。
  const readIds = async () => {
    const view = await callRemote<{ findings: { items: { id: string }[] }[] }>(b, 'orkestEvidence/view', { input: { taskId } })
    return view.findings.flatMap(group => group.items.map(finding => finding.id))
  }
  const deadline = Date.now() + 10_000
  let ids = await readIds()
  while (ids.length < 2 && Date.now() < deadline) {
    await delay(100)
    ids = await readIds()
  }
  assert.equal(ids.length, 2, '两条发现都已写入 Evidence')
  const rec = await callRemote<{ id: string }>(b, 'orkestEvidence/sendFindings', { input: { taskId, findingIds: ids, requestId: randomUUID() } })
  assert.ok(rec.id)
  await a.click(`[data-task-row="${taskId}"]`)
  await a.click(F056_SELECTORS.taskTab('room'))
  await a.locator('[data-orkest-composer-input]').waitFor()
  // 模拟验收面早先只带入第一条，服务端推荐已经包含第二条。
  await a.evaluate(detail => { window.dispatchEvent(new CustomEvent('orkest:bind-finding-brief', { detail })) },
    { taskId, roomId, dispatchId: rec.id, findingIds: [ids[0]!], summaryText: '已绑定一条' })
  await a.locator('[data-composer-bound-brief]').waitFor()
  await a.locator('[data-mention-chip]').first().waitFor()
  const view = () => callRemote<{ messages: unknown[]; dispatches: { state: string }[] }>(b, 'orkestProjection/roomView', { input: { roomId } })
  const before = await view()
  const closed = await callRemote<{ ok: boolean }>(b, 'orkestEvidence/resolveFinding', { input: { findingId: ids[1], note: '只关闭补附项', requestId: randomUUID() } })
  assert.ok(closed.ok)
  const editor = a.locator('[data-orkest-composer-input]')
  await editor.fill('保持正文')
  await editor.press('Enter')
  await a.locator(F056_SELECTORS.composerInvalidSourceBanner).waitFor({ timeout: 10000 })
  assert.equal(await editor.inputValue(), '保持正文')
  const after = await view()
  assert.equal(after.messages.length, before.messages.length)
  assert.deepEqual(after.dispatches.map(d => d.state), before.dispatches.map(d => d.state))
  await a.close()
  await b.close()
})

test('F056-CODE-016 v2.0 任务会话头、筛选、派工工具栏和过程入口', { skip: SKIP }, async t => {
  const page = await env.current.open()
  t.after(async () => { await page.close() })
  await page.setViewportSize({ width: 1440, height: 900 })
  const fx = await createDualProjectFixture(page, 'layout')
  cleanups.push(() => { fx.cleanup() })
  await page.locator(`[data-task-row="${fx.taskA.taskId}"]`).click()
  await page.locator('[data-task-title]').filter({ hasText: 'layout' }).waitFor()
  await page.locator('[data-orkest-composer-input]').waitFor()
  for (const comboRef of [FULL, LIMITED]) {
    const id = await sendVia(page, fx.taskA.roomId, { body: '核对交付内容', comboRef, mode: 'implement' })
    assert.equal((await waitTerminal(page, fx.taskA.roomId, id)).state, 'settled')
    await page.locator(`[data-dispatch-row="${id}"] [data-answer="complete"]`).waitFor()
  }
  const box = async (selector: string) => page.locator('[data-task-paper] ' + selector).first().evaluate(el => {
    const { x, y, width, height } = el.getBoundingClientRect()
    return [x, y, width, height]
  })
  assert.deepEqual(await box('.paperhead'), [314, 42, 1126, 121])
  assert.equal((await box('.paperhead h1'))[0], 342)
  assert.equal(await page.locator('[data-detail-back]').count(), 0)
  assert.deepEqual(await box('.paperhead .actions'), [1240, 60, 172, 28])
  assert.deepEqual(await box('.tabs'), [342, 125, 1070, 38])
  assert.equal(await page.locator('.paperhead .tabs button').first().evaluate(el => getComputedStyle(el).lineHeight), '22px')
  assert.deepEqual(await box('.compose'), [342, 720, 1070, 162])
  assert.deepEqual(await box('.tools .end'), [1306, 840, 96, 32])
  assert.match(await page.locator('.delivery-line .recipient').first().innerText(), /full/u)
  const identity = page.locator('.sent-stamp .send-identity').first()
  assert.equal(await identity.locator('.sender-avatar').innerText(), 'G')
  assert.match(await identity.locator('time').innerText(), /^\d\d:\d\d:\d\d$/u)
  assert.deepEqual((await box('.sender-avatar')).slice(2), (await box('.nameplate [data-avatar]')).slice(2))
  assert.ok(await page.locator('.reply-timing').first().evaluate(el =>
    el.querySelector('button')!.getBoundingClientRect().left - el.querySelector('time')!.getBoundingClientRect().right === 4))
  for (const name of ['添加材料', '派工方式与队列']) assert.ok(await page.getByRole('button', { name, exact: true }).isDisabled())
  await page.getByRole('button', { name: '预览派工', exact: true }).click()
  await page.locator('[data-dispatch-panel]').waitFor()
  await page.locator('[data-room-lead]').waitFor()
  await page.click('[data-dispatch-panel-close]')
  const recipient = page.getByRole('button', { name: '选择成员', exact: true })
  const beforeFilter = await recipient.innerText()
  await page.fill('[data-orkest-composer-input]', '保留草稿')
  const filter = page.locator('[data-room-member-filter][data-room-view="ConversationTools"] button[aria-expanded]').last()
  await filter.click()
  await page.locator('[data-member-filter-option]').filter({ hasText: 'limited' }).first().click()
  assert.equal(await page.locator('[data-dispatch-row]').count(), 1)
  assert.match(await page.locator('[data-member-name]').innerText(), /limited/u)
  assert.equal(await page.locator('.delivery-line').count(), 1)
  assert.equal(await page.locator('.bubble[data-message]').count(), 1)
  assert.equal(await recipient.innerText(), beforeFilter, '顶部阅读筛选不能改派收件人')
  assert.equal(await page.inputValue('[data-orkest-composer-input]'), '保留草稿')
  await filter.click()
  await page.click('[data-member-filter-option="all"]')
  assert.equal(await page.locator('[data-dispatch-row]').count(), 2)

  assert.equal(await page.inputValue('[data-orkest-composer-input]'), '保留草稿')
  await page.setViewportSize({ width: 390, height: 900 })
  await page.waitForSelector('[data-task-paper] .paperhead:visible')
  await page.waitForFunction(() => document.querySelector('.paperhead')?.clientWidth === 390)
  assert.deepEqual(await box('.paperhead'), [0, 48, 390, 132])
  assert.deepEqual((await box('.sender-avatar')).slice(2), (await box('.nameplate [data-avatar]')).slice(2))
  assert.equal((await box('.compose textarea'))[3], 76, '窄屏预留三行正文与 10px 内边距')
  assert.ok(await page.locator('.compose').evaluate(el => el.scrollWidth === el.clientWidth))
  assert.ok(await page.locator('[data-send]').isEnabled())
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.locator('.message-process').first().click()
  await page.waitForSelector('[data-layout-current="inspect"]')
  assert.equal(await page.locator('[data-layout-bar] [data-layout-pin]').count(), 0)
  assert.equal(await page.locator('[data-side-panel] [data-layout-pin]').count(), 1)
  assert.deepEqual(await page.locator('[data-side-panel] header').boundingBox(), { x: 1146, y: 60, width: 278, height: 28 })
  const members = page.locator('[data-process-member]')
  assert.deepEqual(await members.first().boundingBox(), { x: 1146, y: 102, width: 278, height: 44 })
  assert.equal(await members.count(), 2)
  await members.filter({ hasText: /limited/u }).click()
  assert.match(await page.locator('[data-process-member][aria-current]').innerText(), /limited/u)
  await page.click('[data-process-locate]')
  assert.match(await page.locator('[data-dispatch-row]:focus [data-member-name]').innerText(), /limited/u)
  assert.equal(await page.inputValue('[data-orkest-composer-input]'), '保留草稿')
})
