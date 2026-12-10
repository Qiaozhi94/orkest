/**
 * F038-CODE-004（`IR-002` / `AC-010`；design §4）—— 独立会话（无任务）审批档的**行为**测试：
 * 审批请求判定（`approval-intake.ts`）与审批卡信息（`approval-card-info.ts`）都按 Room 自身的档，而不是退回全局缺省「标准」。
 * 结构断言（`tier-scope-registry.test.ts`）只管消费方调用共享入口；这里锁住「调了入口、而且入口取的是会话档」的结果。
 * 变异：把 intake 或卡片信息的无任务分支改成固定标准档，下面各用例都应变红。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { executionIdOf } from '@qiaozhi/orkest-core-domain'
import type { ApprovalTier } from '@qiaozhi/orkest-contracts'

import { CODEX, dispatchHarness } from './support/dispatch-harness.ts'
import { bash, observed, requestApproval } from './support/approval-harness.ts'
import type { Harness } from './support/approval-harness.ts'

/** 在一个独立会话（无任务、Room 自带档）里派一件工作，返回它的执行与会话 id。 */
async function soloDispatch(h: Harness, roomId: string, tier: ApprovalTier | undefined): Promise<{ executionId: string; sessionId: string }> {
  h.executors.setCapabilities('codex', { approvals: true, approvals_active: true, steer_followup: true })
  await h.f.store.put('rooms', { room_id: roomId, title: roomId, state: 'active', created_at: h.f.now(), ...(tier === undefined ? {} : { approval_tier: tier }) })
  const sent = await h.dispatch.send({ roomId, clientMessageId: `m-${roomId}`, body: '@codex 看看', mentions: [{ comboRef: CODEX.comboRef }], mode: 'implement' })
  assert.ok(sent.ok, sent.ok ? '' : `${sent.code}: ${sent.message}`)
  await h.elapse()
  const exec = h.f.store.get('executions', executionIdOf(sent.dispatches[0]!.dispatch_id))
  assert.ok(exec !== undefined, '执行已写')
  return { executionId: exec.execution_id, sessionId: exec.executor_session_id }
}

/** 改独立会话的档（直接写存储：设档接口另有测试，这里只造「运行中改档」的前提）。 */
async function setRoomTier(h: Harness, roomId: string, tier: ApprovalTier): Promise<void> {
  await h.f.store.put('rooms', { ...(h.f.store.get('rooms', roomId)!), approval_tier: tier })
}

test('独立会话 · 严格档：连预置只读命令也不自动放行（出卡等人），不回送', async () => {
  const h = await dispatchHarness()
  try {
    const { executionId, sessionId } = await soloDispatch(h, 'room_strict', 'strict')
    await requestApproval(h, sessionId, '1', bash('ls -la', 'call-1'))
    assert.deepEqual(h.executors.calls.approve, [], '严格档不自动应答（若退回标准档，ls 会被预置只读包放行）')
    assert.equal(observed(h, executionId), 'waiting_approval')
  } finally { await h.f.close() }
})

test('独立会话 · 自动档：未命中红线的请求自动放行；红线照样出卡', async () => {
  const h = await dispatchHarness()
  try {
    const { executionId, sessionId } = await soloDispatch(h, 'room_auto', 'auto')
    await requestApproval(h, sessionId, '1', bash('npm install left-pad', 'call-1'))
    assert.deepEqual(h.executors.calls.approve.map(a => a.decision), ['allow'], '自动档自动应答（若退回标准档，会出卡等人）')
    await requestApproval(h, sessionId, '2', bash('git push --force origin main', 'call-2'))
    assert.equal(h.executors.calls.approve.length, 1, '红线在自动档也出卡')
    assert.equal(observed(h, executionId), 'waiting_approval')
  } finally { await h.f.close() }
})

test('独立会话 · 缺字段按标准档：预置只读放行、未命中出卡', async () => {
  const h = await dispatchHarness()
  try {
    const { sessionId } = await soloDispatch(h, 'room_plain', undefined)
    await requestApproval(h, sessionId, '1', bash('ls -la', 'call-1'))
    assert.equal(h.executors.calls.approve.length, 1, '标准档预置只读包放行')
    await requestApproval(h, sessionId, '2', bash('npm publish', 'call-2'))
    assert.equal(h.executors.calls.approve.length, 1, '未命中出卡')
  } finally { await h.f.close() }
})

test('独立会话 · 运行中改档立即生效：下一条请求按新档判定', async () => {
  const h = await dispatchHarness()
  try {
    const { sessionId } = await soloDispatch(h, 'room_live', 'strict')
    await requestApproval(h, sessionId, '1', bash('ls', 'call-1'))
    assert.equal(h.executors.calls.approve.length, 0, '严格档：出卡')
    await setRoomTier(h, 'room_live', 'auto')
    await requestApproval(h, sessionId, '2', bash('ls', 'call-2'))
    assert.deepEqual(h.executors.calls.approve.map(a => a.requestId), ['2'], '改成自动档后下一条自动放行（档位每次现读）')
  } finally { await h.f.close() }
})

test('独立会话 · 审批卡信息：严格档隐藏派工授权、无任务不给升档；自动档同样按会话档', async () => {
  const h = await dispatchHarness()
  try {
    const strict = await soloDispatch(h, 'room_card_strict', 'strict')
    await requestApproval(h, strict.sessionId, '1', bash('npm test', 'call-1'))
    const info = await h.dispatch.approvalCardInfo({ executionId: strict.executionId, requestId: '1' })
    assert.ok(info.ok)
    assert.deepEqual([info.tier, info.askReason, info.hideGrantDispatch, info.hideUpgrade], ['strict', 'strict', true, true], '严格档：不给「总是允许（本次派工）」，没有任务可切（卡片若退回标准档，hideGrantDispatch 为假）')

    const auto = await soloDispatch(h, 'room_card_auto', 'auto')
    await requestApproval(h, auto.sessionId, '1', bash('git push --force origin main', 'call-9'))
    const redLine = await h.dispatch.approvalCardInfo({ executionId: auto.executionId, requestId: '1' })
    assert.ok(redLine.ok)
    assert.deepEqual([redLine.tier, redLine.askReason, redLine.hideGrantDispatch], ['auto', 'red_line', false])
  } finally { await h.f.close() }
})
