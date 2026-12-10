/**
 * F018 T020 — 逐请求的待答账本（spec FR-006；design §5.4）。
 *
 * `waiting_approval` 由「账本非空」派生：Codex 每答一张就发一次 `running`，同一执行还有待答项时不得把执行改成 `running`
 * ——否则第二张卡在界面上消失、批量也看不到它，CLI 却仍卡在那张审批上。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { at, dispatchHarness } from './support/dispatch-harness.ts'
import { approvalOp, bash, observed, requestApproval } from './support/approval-harness.ts'

test('同一执行两张并行审批：答完第一张、CLI 报 running，执行仍为 waiting_approval；两张都答完才回到 running', async () => {
  const h = await dispatchHarness()
  try {
    h.executors.setCapabilities('codex', { approvals: true, approvals_active: true })
    const { executionId, sessionId } = await h.dispatched()
    await requestApproval(h, sessionId, '1', bash('npm test'))
    await requestApproval(h, sessionId, '2', bash('npm run build'))
    assert.equal(observed(h, executionId), 'waiting_approval')

    const first = await h.dispatch.answerApproval({ executionId, requestId: '1', decision: 'allow' })
    assert.ok(first.ok, '第一张能答')
    await h.emit(sessionId, { kind: 'status', state: 'running', ...at(5) })
    assert.equal(observed(h, executionId), 'waiting_approval', '第二张仍待答：不改成 running')

    const second = await h.dispatch.answerApproval({ executionId, requestId: '2', decision: 'deny' })
    assert.ok(second.ok, '第二张也能答')
    await h.emit(sessionId, { kind: 'status', state: 'running', ...at(6) })
    assert.equal(observed(h, executionId), 'running')
    assert.deepEqual(h.executors.calls.approve.map(a => [a.requestId, a.decision]), [['1', 'allow'], ['2', 'deny']])
  } finally { await h.f.close() }
})

test('执行结束即清空它的待答项：之后再答那张卡拒绝（approval_not_pending），不回送、不落 operation', async () => {
  const h = await dispatchHarness()
  try {
    h.executors.setCapabilities('codex', { approvals: true, approvals_active: true })
    const { executionId, sessionId } = await h.dispatched()
    await requestApproval(h, sessionId, '1', bash('npm test'))
    await h.emit(sessionId, { kind: 'turn_completed', ...at(5) })
    const r = await h.dispatch.answerApproval({ executionId, requestId: '1', decision: 'allow' })
    assert.equal('code' in r ? r.code : 'answered', 'approval_not_pending')
    assert.equal(approvalOp(h, executionId, '1'), undefined)
    assert.deepEqual(h.executors.calls.approve, [])
  } finally { await h.f.close() }
})

test('账本里没有的 requestId（从没来问过）：拒绝，即使执行正处在 waiting_approval', async () => {
  const h = await dispatchHarness()
  try {
    h.executors.setCapabilities('codex', { approvals: true, approvals_active: true })
    const { executionId, sessionId } = await h.dispatched()
    await requestApproval(h, sessionId, '1', bash('npm test'))
    const r = await h.dispatch.answerApproval({ executionId, requestId: '7', decision: 'allow' })
    assert.equal('code' in r ? r.code : 'answered', 'approval_not_pending')
    assert.deepEqual(h.executors.calls.approve, [])
  } finally { await h.f.close() }
})

test('待答项对应的调用已出结果（CLI 侧先行了结，如本机钩子抢先应答）：移出账本，running 即回到 running', async () => {
  const h = await dispatchHarness()
  try {
    h.executors.setCapabilities('codex', { approvals: true, approvals_active: true })
    const { executionId, sessionId } = await h.dispatched()
    await requestApproval(h, sessionId, '1', bash('npm test', 'call-1'))
    await h.emit(sessionId, { kind: 'tool_result', callId: 'call-1', output: 'ok', status: 'completed', ...at(5) })
    await h.emit(sessionId, { kind: 'status', state: 'running', ...at(6) })
    assert.equal(observed(h, executionId), 'running')
    const r = await h.dispatch.answerApproval({ executionId, requestId: '1', decision: 'allow' })
    assert.equal('code' in r ? r.code : 'answered', 'approval_not_pending')
  } finally { await h.f.close() }
})
