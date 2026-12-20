/**
 * F062（AC-001 / AC-003 / AC-005 / UX-001 / UX-002）：
 * 真实宿主隔离浏览器 E2E：
 * 1. 任务会话默认行为恒由 Host 真源驱动（连续追问不跳 verify、零 localStorage 补丁；显式检视后立即回落 implement）；
 * 2. 独立会话默认 discuss，显式切 implement 后由 Host 延续 implement；
 * 3. 同组合多轮开发轨 verify 复用同一专职检视成员（无 #2/#3、独立性不降级）、面板准确区分首轮新开与续用隔离会话、
 *    主理人只列常规成员且 setRoomLead 拒绝 reviewer，显式 @ 检视成员不改写默认行为并按 verify 路由。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { RoomView } from '@qiaozhi/orkest-core-service/types'

import { FULL, LIMITED, sendVia, waitTerminal } from './support/evidence.ts'
import { openNewTask } from './support/notify.ts'
import { lastDispatch, mention, newTask, openMemberProcess, send, SKIP, useEnv } from './support/orkest.ts'
import { callRemote } from './support/remote.ts'

const env = useEnv()

test('F062 AC-001 / UX-001：任务会话连续追问恒为 implement（零 localStorage 绕行），显式检视后自动回落 implement', { skip: SKIP }, async t => {
  const page = await env.current.open()
  t.after(async () => { await page.close() })
  await newTask(page, 'F062 默认行为稳定')

  const button = page.locator('[data-mode-button]')
  assert.equal(await button.getAttribute('data-mode-button'), 'implement')

  await send(page, '第一轮实现代码', ['c:e2e-full'])
  await lastDispatch(page).locator('[data-answer="complete"]').waitFor({ timeout: 20_000 })
  assert.equal(await lastDispatch(page).getAttribute('data-dispatch-mode'), 'implement')
  assert.equal(await button.getAttribute('data-mode-button'), 'implement', '实现结算后默认行为不得跳成 verify')

  for (let i = 2; i <= 4; i++) {
    await send(page, `第 ${i} 轮直接追问`, [])
    await page.locator('[data-dispatch-row]').nth(i - 1).locator('[data-answer="complete"]').waitFor({ timeout: 20_000 })
    assert.equal(await lastDispatch(page).getAttribute('data-dispatch-mode'), 'implement', `第 ${i} 轮追问必须保持 implement`)
  }
  const storedBehaviorKeys = await page.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('orkest.room.behavior.')))
  assert.deepEqual(storedBehaviorKeys, [], '不得再写 localStorage 默认行为补丁')

  // 显式执行一次检视（4 轮实现各开出进行中实例，需先在归入行任选其一），发出后输入框自动回到 Host 默认行为 implement
  await page.click('[data-mode-button]')
  await page.click('[data-mode-choice="verify"]')
  await page.locator('[data-dispatch-panel] [data-subject-select]').waitFor({ timeout: 10_000 })
  await page.locator('[data-instance-pick] [data-instance-option] input').first().click()
  await page.fill('[data-orkest-composer-input]', '显式发起检视')
  await page.click('[data-send]')
  await page.locator('[data-dispatch-row][data-dispatch-mode="verify"] [data-answer="complete"]').waitFor({ timeout: 20_000 })
  await page.waitForFunction(() => document.querySelector('[data-mode-button]')?.getAttribute('data-mode-button') === 'implement', undefined, { timeout: 10_000 })
})

test('F062 AC-001 / UX-001：独立会话 startRoom 默认 discuss，显式切 implement 后由 Host 延续 implement', { skip: SKIP }, async t => {
  const page = await env.current.open()
  t.after(async () => { await page.close() })
  const created = await callRemote<{ room: { room_id: string }; send: { dispatches: readonly { dispatch_id: string; mode?: string }[] } }>(page, 'orkestRooms/startRoom', {
    input: { idempotencyKey: `f062-solo-${Date.now()}`, clientMessageId: `f062-solo-m1-${Date.now()}`, body: '独立会话聊聊架构', mentions: [{ comboRef: FULL }] },
  })
  assert.equal(created.send.dispatches[0]?.mode, 'discuss', '独立会话首派默认 discuss')
  const roomId = created.room.room_id
  await waitTerminal(page, roomId, created.send.dispatches[0]!.dispatch_id)

  const rv1 = await callRemote<RoomView>(page, 'orkestProjection/roomView', { input: { roomId } })
  assert.equal(rv1.defaultBehavior, 'discuss')

  const d2 = await sendVia(page, roomId, { body: '直接改代码', comboRef: FULL, mode: 'implement' })
  assert.equal((await waitTerminal(page, roomId, d2)).state, 'settled')
  const rv2 = await callRemote<RoomView>(page, 'orkestProjection/roomView', { input: { roomId } })
  assert.equal(rv2.defaultBehavior, 'implement')
})

test('F062 AC-003 / AC-005 / UX-002：真实投影复用同一专职检视成员、面板区分新开/续用、主理人排除检视并拒 setRoomLead', { skip: SKIP }, async t => {
  const page = await env.current.open()
  t.after(async () => { await page.close() })
  const { roomId } = await openNewTask(page, 'F062 检视成员复用与角色联调')

  const implId = await sendVia(page, roomId, { body: '实现接口', comboRef: FULL, mode: 'implement' })
  assert.equal((await waitTerminal(page, roomId, implId)).state, 'settled')
  await page.locator(`[data-dispatch-row="${implId}"] [data-answer="complete"]`).waitFor({ timeout: 20_000 })

  // 第 1 轮检视前：面板提示「将新开独立检视会话（与实现隔离）」
  await page.click('[data-context-settings]')
  const panel = page.locator('[data-dispatch-panel]')
  await panel.locator('[data-mode-option="verify"] input').click()
  await mention(page, 'p:')
  assert.match(await panel.locator('[data-fresh-notice]').innerText(), /将新开独立检视会话（与实现隔离）/)
  await panel.locator('[data-subject-select]').waitFor()
  await page.fill('[data-orkest-composer-input]', '第一轮检视')
  await page.click('[data-send]')
  await page.locator('[data-dispatch-row][data-dispatch-mode="verify"]').first().locator('[data-answer="complete"]').waitFor({ timeout: 20_000 })

  // 第 2 轮检视前：面板提示「将续用独立检视会话（与实现隔离）」
  await page.click('[data-context-settings]')
  await panel.locator('[data-mode-option="verify"] input').click()
  assert.match(await panel.locator('[data-fresh-notice]').innerText(), /将续用独立检视会话（与实现隔离）/)
  await panel.locator('[data-subject-select]').waitFor()
  await page.fill('[data-orkest-composer-input]', '第二轮检视')
  await page.click('[data-send]')
  await page.locator('[data-dispatch-row][data-dispatch-mode="verify"]').nth(1).locator('[data-answer="complete"]').waitFor({ timeout: 20_000 })

  // 核对第 2 轮检视独立性仍为 correlated（不降级）且与第 1 轮复用同一专职检视成员
  const secondVerifyRow = page.locator('[data-dispatch-row][data-dispatch-mode="verify"]').nth(1)
  const secondVerifyPanel = await openMemberProcess(secondVerifyRow)
  assert.equal(await secondVerifyPanel.locator('[data-independence]').getAttribute('data-independence'), 'correlated')

  const rv = await callRemote<RoomView>(page, 'orkestProjection/roomView', { input: { roomId } })
  const verifyDispatches = rv.dispatches.filter(d => d.mode === 'verify')
  assert.equal(verifyDispatches.length, 2)
  assert.equal(verifyDispatches[0]!.target_participant_id, verifyDispatches[1]!.target_participant_id, '两轮同组合检视复用同一专职检视成员')
  const reviewers = rv.participants.filter(p => p.kind === 'agent' && p.role === 'reviewer')
  assert.equal(reviewers.length, 1, '同组合只存在一位专职检视成员，零 #2/#3 刷屏')
  const reviewerId = reviewers[0]!.participant_id

  // 服务端 setRoomLead 拒绝将 reviewer 设为主理人
  const leadRes = await callRemote<{ ok?: false; code?: string }>(page, 'orkestRooms/setRoomLead', { input: { roomId, participantId: reviewerId } })
  assert.equal(leadRes.code, 'invalid_input')

  // 加入第二位常规成员后，主理人下拉只列两位常规成员（排除 · 检视）
  const impl2 = await sendVia(page, roomId, { body: '第二位常规成员', comboRef: LIMITED, mode: 'implement' })
  assert.equal((await waitTerminal(page, roomId, impl2)).state, 'settled')
  await page.click('[data-context-settings]')
  await page.locator('[data-room-lead]').click()
  const leadOptions = page.locator('[data-lead-option]')
  await leadOptions.first().waitFor()
  assert.equal(await leadOptions.count(), 2)
  assert.doesNotMatch((await leadOptions.allInnerTexts()).join(' '), /检视/u)
  await page.keyboard.press('Escape')
  await page.click('[data-dispatch-panel-close]')

  // 显式 @ 检视成员且不切换行为：按钮保持 implement，发送后由 Host 路由为 verify 并复用同一检视成员
  await page.locator('[data-mention-picker]').click()
  const reviewerOption = page.locator('[data-mention-option^="p:"]').filter({ hasText: '· 检视' })
  assert.equal(await reviewerOption.count(), 1)
  await reviewerOption.click()
  assert.equal(await page.locator('[data-mode-button]').getAttribute('data-mode-button'), 'implement')
  await page.fill('[data-orkest-composer-input]', '第三轮直接 @ 检视追问')
  await page.click('[data-send]')
  await page.locator('[data-dispatch-row][data-dispatch-mode="verify"]').nth(2).locator('[data-answer="complete"]').waitFor({ timeout: 20_000 })
  const rv3 = await callRemote<RoomView>(page, 'orkestProjection/roomView', { input: { roomId } })
  const v3 = rv3.dispatches.filter(d => d.mode === 'verify')[2]!
  assert.equal(v3.target_participant_id, reviewerId)
})
