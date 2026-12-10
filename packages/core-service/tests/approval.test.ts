/**
 * T035 — Room 内审批应答（spec FR-010 / IR-005 / UX-004；AC-014）。
 *
 * 幂等键 = (execution_id, requestId) 派生的 operation id：原生 requestId 只在单个 CLI 进程内唯一，重启接管或
 * 续派后同一会话会重新从小号发请求——用会话 id 作键会让新请求撞上旧的已结算 operation 而被吞。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { approvalOperationIdOf } from '@qiaozhi/orkest-core-domain'

import { DispatchService } from '../src/logic.ts'
import { CODEX, ZCODE, at, dispatchHarness } from './support/dispatch-harness.ts'
import { fakeScratch } from './support/fake-scratch.ts'

async function waitingForApproval(h: Awaited<ReturnType<typeof dispatchHarness>>, clientMessageId = 'm-1', body = '@codex 干活', refs?: readonly string[]) {
  const d = await h.dispatched(clientMessageId, body, refs)
  // F018：单次应答显式给出目标执行（answerApproval({ executionId, requestId, decision })）。
  await h.emit(d.sessionId, { kind: 'approval_request', requestId: '1', approvalKind: 'command_execution', detail: { command: 'rm -rf build' }, ...at(1) })
  return d
}

test('允许：经 F002 approve 回送（带 sessionId、单次作用域），决定记入 approval operation', async () => {
  const h = await dispatchHarness()
  try {
    h.executors.setCapabilities('codex', { approvals: true, approvals_active: true })
    const { dispatchId, executionId, sessionId } = await waitingForApproval(h)
    const r = await h.dispatch.answerApproval({ executionId, requestId: '1', decision: 'allow' })
    assert.deepEqual('decision' in r ? [r.decision, r.repeated] : r.code, ['allow', false])
    assert.deepEqual(h.executors.calls.approve, [{ requestId: '1', sessionId, decision: 'allow', scope: 'once' }])
    const op = h.f.operations.get(approvalOperationIdOf(executionId, '1'))!
    assert.deepEqual([op.kind, op.state, op.outcome, op.dispatch_id, op.execution_id], ['approval', 'settled', 'allow', dispatchId, executionId])
  } finally { await h.f.close() }
})

test('拒绝同样经 F002 回送并记录', async () => {
  const h = await dispatchHarness()
  try {
    h.executors.setCapabilities('codex', { approvals: true, approvals_active: true })
    const { executionId } = await waitingForApproval(h)
    await h.dispatch.answerApproval({ executionId, requestId: '1', decision: 'deny' })
    assert.equal(h.executors.calls.approve[0]?.decision, 'deny')
    assert.equal(h.f.operations.get(approvalOperationIdOf(executionId, '1'))?.outcome, 'deny')
  } finally { await h.f.close() }
})

test('重复应答（连点 / 两端同时点）：只有第一次生效，之后返回原结果，不向 CLI 重复回送', async () => {
  const h = await dispatchHarness()
  try {
    h.executors.setCapabilities('codex', { approvals: true, approvals_active: true })
    const { executionId } = await waitingForApproval(h)
    const [a, b] = await Promise.all([h.dispatch.answerApproval({ executionId, requestId: '1', decision: 'allow' }), h.dispatch.answerApproval({ executionId, requestId: '1', decision: 'deny' })])
    assert.equal(h.executors.calls.approve.length, 1)
    assert.deepEqual('decision' in b ? [b.decision, b.repeated] : b.code, ['allow', true], '第二次拿到的是第一次的决定')
    void a
  } finally { await h.f.close() }
})

test('应答 → 重启 → 再应答：查到已结算的 operation 即返回原结果，只回送一次', async () => {
  const h = await dispatchHarness()
  try {
    h.executors.setCapabilities('codex', { approvals: true, approvals_active: true })
    const { executionId } = await waitingForApproval(h)
    await h.dispatch.answerApproval({ executionId, requestId: '1', decision: 'allow' })
    h.dispatch.close()
    const f2 = await h.f.reopen()
    try {
      const again = new DispatchService({ ...f2, executors: h.executors, fallbackWorkspace: '/repo', scratch: fakeScratch(), resolveCombo: () => CODEX })
      again.markReady()
      const r = await again.answerApproval({ executionId, requestId: '1', decision: 'allow' })
      assert.deepEqual('decision' in r ? [r.decision, r.repeated] : r.code, ['allow', true])
      assert.equal(h.executors.calls.approve.length, 1)
      again.close()
    } finally { await f2.close() }
  } catch (e) { await h.f.close().catch(() => undefined); throw e }
})

test('续派后新一轮出现同号 requestId：按新执行派生新 operation，正常回送，不被旧 operation 吞掉', async () => {
  const h = await dispatchHarness()
  try {
    h.executors.setCapabilities('codex', { approvals: true, approvals_active: true })
    const first = await waitingForApproval(h)
    await h.dispatch.answerApproval({ executionId: first.executionId, requestId: '1', decision: 'allow' })
    await h.emit(first.sessionId, { kind: 'status', state: 'running', ...at(2) })
    await h.emit(first.sessionId, { kind: 'turn_completed', ...at(3) })
    const second = await waitingForApproval(h, 'm-2', '@codex 再来')
    await h.dispatch.answerApproval({ executionId: second.executionId, requestId: '1', decision: 'deny' })
    assert.deepEqual(h.executors.calls.approve.map(a => a.decision), ['allow', 'deny'])
  } finally { await h.f.close() }
})

test('approvals = false：拒绝并写明「<执行器> 不支持审批转交」，不回送', async () => {
  const h = await dispatchHarness()
  try {
    h.executors.setCapabilities('zcode', { approvals: false })
    const { executionId } = await waitingForApproval(h, 'm-1', '@zcode 干活', [ZCODE.comboRef])
    const r = await h.dispatch.answerApproval({ executionId, requestId: '1', decision: 'allow' })
    assert.equal('code' in r ? r.code : 'answered', 'capability_unsupported')
    if ('code' in r) { assert.match(r.message, /zcode 不支持审批转交/); assert.doesNotMatch(r.message, /后续版本/) }
    assert.deepEqual(h.executors.calls.approve, [])
  } finally { await h.f.close() }
})

test('执行并不在等待审批：拒绝（approval_not_pending），不回送、不落 operation', async () => {
  const h = await dispatchHarness()
  try {
    h.executors.setCapabilities('codex', { approvals: true, approvals_active: true })
    const { executionId } = await h.dispatched()
    const r = await h.dispatch.answerApproval({ executionId, requestId: '9', decision: 'allow' })
    assert.equal('code' in r ? r.code : 'answered', 'approval_not_pending')
    assert.equal(h.f.operations.get(approvalOperationIdOf(executionId, '9')), undefined)
    assert.deepEqual(h.executors.calls.approve, [])
  } finally { await h.f.close() }
})

test('F002 拒绝回送：operation 落 failed(拒绝码)，拒绝原样返回；再点返回同一失败结果、不重发', async () => {
  const h = await dispatchHarness()
  try {
    h.executors.setCapabilities('codex', { approvals: true, approvals_active: true })
    const { executionId } = await waitingForApproval(h)
    h.executors.reject('approve', 'not_deliverable')
    const r = await h.dispatch.answerApproval({ executionId, requestId: '1', decision: 'allow' })
    assert.equal('code' in r ? r.code : 'answered', 'approval_rejected')
    assert.deepEqual([h.f.operations.get(approvalOperationIdOf(executionId, '1'))?.state], ['failed'])
    const again = await h.dispatch.answerApproval({ executionId, requestId: '1', decision: 'allow' })
    assert.equal('code' in again ? again.code : 'answered', 'approval_rejected')
    assert.equal(h.executors.calls.approve.length, 1)
  } finally { await h.f.close() }
})

test('第一次是拒绝：之后的重复应答（即使点的是允许）也返回「拒绝」（补测：变异存活项）', async () => {
  const h = await dispatchHarness()
  try {
    h.executors.setCapabilities('codex', { approvals: true, approvals_active: true })
    const { executionId } = await waitingForApproval(h)
    await h.dispatch.answerApproval({ executionId, requestId: '1', decision: 'deny' })
    const again = await h.dispatch.answerApproval({ executionId, requestId: '1', decision: 'allow' })
    assert.deepEqual('decision' in again ? [again.decision, again.repeated] : again.code, ['deny', true])
    assert.equal(h.executors.calls.approve.length, 1)
  } finally { await h.f.close() }
})
