/**
 * F008 FR-006 / IR-004 / AC-005 —— Core 的作答入口 `answerInput`（照 `approval.test.ts`）与待作答账本：
 * - 可应答 `input_request` 进账本，执行器报 `awaiting_input` → `waiting_input`；作答经 F002 `answerInput` 回送（带 sessionId），
 *   记 `input_answer` operation；回 `running` 后账本空才转 `running`；
 * - 幂等键 (execution_id, requestId)：连点 / 两端同时点只回送一次，第二次返回第一次的动作；
 * - 拒绝：执行不在 `waiting_input`（`input_not_pending`，不落 operation）；还有待审批（先处理审批）；执行器服务不支持 / 会话不支持作答
 *  （`capability_unsupported`）；执行器未接受（`input_rejected`，operation failed）；accept 不带答案（`invalid_input`）；
 * - 只读提问（`answerable: false`）不进账本、不转 `waiting_input`。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { inputAnswerOperationIdOf } from '@qiaozhi/orkest-core-domain'

import { ZCODE, at, dispatchHarness } from './support/dispatch-harness.ts'

type H = Awaited<ReturnType<typeof dispatchHarness>>
const QUESTIONS = [{ id: 'Which color?', question: 'Which color?', multiSelect: false, options: [{ id: 'red', label: 'red' }] }]

async function waitingForInput(h: H, clientMessageId = 'm-1', requestId = 'perm_q') {
  const d = await h.dispatched(clientMessageId, '@zcode 问我', [ZCODE.comboRef])
  await h.emit(d.sessionId, { kind: 'status', state: 'running', ...at(1) })
  await h.emit(d.sessionId, { kind: 'input_request', requestId, prompt: 'Which color?', questions: QUESTIONS, ...at(2) })
  await h.emit(d.sessionId, { kind: 'status', state: 'awaiting_input', ...at(3) })
  return d
}
const observed = (h: H, executionId: string) => h.f.store.get('executions', executionId)?.observed_state

test('提问进账本 → waiting_input；作答经 F002 answerInput 回送（带 sessionId），记 input_answer operation；执行器回 running 后转 running', async () => {
  const h = await dispatchHarness()
  try {
    const { dispatchId, executionId, sessionId } = await waitingForInput(h)
    assert.equal(observed(h, executionId), 'waiting_input')
    const r = await h.dispatch.answerInput({ executionId, requestId: 'perm_q', action: 'accept', answers: { 'Which color?': 'teal' } })
    assert.deepEqual('action' in r ? [r.action, r.repeated] : r.code, ['accept', false])
    assert.deepEqual(h.executors.calls.answerInput, [{ requestId: 'perm_q', sessionId, action: 'accept', answers: { 'Which color?': 'teal' } }])
    const op = h.f.operations.get(inputAnswerOperationIdOf(executionId, 'perm_q'))!
    assert.deepEqual([op.kind, op.state, op.outcome, op.dispatch_id, op.execution_id], ['input_answer', 'settled', 'accept', dispatchId, executionId])
    await h.emit(sessionId, { kind: 'status', state: 'running', ...at(4) })
    assert.equal(observed(h, executionId), 'running')
  } finally { await h.f.close() }
})

test('跳过（decline）同样回送并记录，不带答案', async () => {
  const h = await dispatchHarness()
  try {
    const { executionId, sessionId } = await waitingForInput(h)
    await h.dispatch.answerInput({ executionId, requestId: 'perm_q', action: 'decline' })
    assert.deepEqual(h.executors.calls.answerInput, [{ requestId: 'perm_q', sessionId, action: 'decline' }])
    assert.equal(h.f.operations.get(inputAnswerOperationIdOf(executionId, 'perm_q'))?.outcome, 'decline')
  } finally { await h.f.close() }
})

test('重复提交（连点 / 两端同时点）：只回送一次，第二次返回第一次的动作', async () => {
  const h = await dispatchHarness()
  try {
    const { executionId } = await waitingForInput(h)
    const [a, b] = await Promise.all([
      h.dispatch.answerInput({ executionId, requestId: 'perm_q', action: 'accept', answers: { 'Which color?': 'red' } }),
      h.dispatch.answerInput({ executionId, requestId: 'perm_q', action: 'decline' }),
    ])
    assert.equal(h.executors.calls.answerInput.length, 1)
    assert.deepEqual('action' in b ? [b.action, b.repeated] : b.code, ['accept', true])
    void a
  } finally { await h.f.close() }
})

test('执行不在等待作答：input_not_pending，不回送、不落 operation', async () => {
  const h = await dispatchHarness()
  try {
    const { executionId } = await h.dispatched('m-1', '@zcode 干活', [ZCODE.comboRef])
    const r = await h.dispatch.answerInput({ executionId, requestId: 'perm_x', action: 'decline' })
    assert.equal('code' in r ? r.code : 'answered', 'input_not_pending')
    assert.deepEqual(h.executors.calls.answerInput, [])
    assert.equal(h.f.operations.get(inputAnswerOperationIdOf(executionId, 'perm_x')), undefined)
  } finally { await h.f.close() }
})

test('审批与提问同时挂起（spec §5 表）：先 waiting_approval；答完审批提问仍在 → waiting_input；作答后审批又来 → waiting_approval；等审批时作答被拒', async () => {
  const h = await dispatchHarness()
  try {
    h.executors.setCapabilities('zcode', { approvals: true, approvals_active: true })
    const { executionId, sessionId } = await waitingForInput(h)
    await h.emit(sessionId, { kind: 'approval_request', requestId: 'perm_a', approvalKind: 'file_write', detail: {}, ...at(4) })
    await h.emit(sessionId, { kind: 'status', state: 'awaiting_approval', ...at(5) })
    assert.equal(observed(h, executionId), 'waiting_approval')
    const early = await h.dispatch.answerInput({ executionId, requestId: 'perm_q', action: 'decline' })
    assert.ok('code' in early && early.code === 'input_not_pending' && /先处理审批/u.test(early.message))
    await h.dispatch.answerApproval({ executionId, requestId: 'perm_a', decision: 'allow' })
    await h.emit(sessionId, { kind: 'status', state: 'awaiting_input', ...at(6) })
    assert.equal(observed(h, executionId), 'waiting_input', '审批答完而提问仍挂着')
    // Codex 式的 running（每答一张就发）不把仍有待作答项的执行改成 running。
    await h.emit(sessionId, { kind: 'status', state: 'running', ...at(7) })
    assert.equal(observed(h, executionId), 'waiting_input')
    await h.dispatch.answerInput({ executionId, requestId: 'perm_q', action: 'decline' })
    await h.emit(sessionId, { kind: 'status', state: 'running', ...at(8) })
    assert.equal(observed(h, executionId), 'running')
  } finally { await h.f.close() }
})

test('执行器服务没有 answerInput / 会话不支持作答：capability_unsupported；执行器拒收：input_rejected，operation failed', async () => {
  const h = await dispatchHarness()
  try {
    const { executionId } = await waitingForInput(h)
    h.executors.rejectWith('answerInput', 'unsupported', 'codex 不支持回答提问')
    const r = await h.dispatch.answerInput({ executionId, requestId: 'perm_q', action: 'decline' })
    assert.equal('code' in r ? r.code : 'answered', 'capability_unsupported')
    const h2 = await dispatchHarness()
    try {
      const d2 = await waitingForInput(h2)
      h2.executors.rejectWith('answerInput', 'protocol', '进程已退出')
      const r2 = await h2.dispatch.answerInput({ executionId: d2.executionId, requestId: 'perm_q', action: 'decline' })
      assert.equal('code' in r2 ? r2.code : 'answered', 'input_rejected')
      assert.equal(h2.f.operations.get(inputAnswerOperationIdOf(d2.executionId, 'perm_q'))?.state, 'failed')
    } finally { await h2.f.close() }
    const bare = await dispatchHarness()
    try {
      const d3 = await waitingForInput(bare)
      ;(bare.executors as unknown as { answerInput?: unknown }).answerInput = undefined
      const r3 = await bare.dispatch.answerInput({ executionId: d3.executionId, requestId: 'perm_q', action: 'decline' })
      assert.equal('code' in r3 ? r3.code : 'answered', 'capability_unsupported')
    } finally { await bare.f.close() }
  } finally { await h.f.close() }
})

test('accept 不带答案：invalid_input，不回送', async () => {
  const h = await dispatchHarness()
  try {
    const { executionId } = await waitingForInput(h)
    const r = await h.dispatch.answerInput({ executionId, requestId: 'perm_q', action: 'accept' })
    assert.equal('code' in r ? r.code : 'answered', 'invalid_input')
    assert.deepEqual(h.executors.calls.answerInput, [])
  } finally { await h.f.close() }
})

test('F008-CODE-009：缺题 / 空答案在回送前就拒（invalid_input），不开 operation——之后照常可以补全再提交或跳过', async () => {
  const h = await dispatchHarness()
  try {
    const { executionId } = await waitingForInput(h)
    const incomplete: Record<string, string | string[]>[] = [{ other: 'x' }, { 'Which color?': '  ' }, { 'Which color?': [] }]
    for (const answers of incomplete) {
      const r = await h.dispatch.answerInput({ executionId, requestId: 'perm_q', action: 'accept', answers })
      assert.equal('code' in r ? r.code : 'answered', 'invalid_input', JSON.stringify(answers))
    }
    assert.deepEqual(h.executors.calls.answerInput, [])
    assert.equal(h.f.operations.get(inputAnswerOperationIdOf(executionId, 'perm_q')), undefined, '校验失败不落 operation')
    const ok = await h.dispatch.answerInput({ executionId, requestId: 'perm_q', action: 'accept', answers: { 'Which color?': 'teal' } })
    assert.deepEqual('action' in ok ? [ok.action, ok.repeated] : ok.code, ['accept', false])
  } finally { await h.f.close() }
})

test('只读提问（answerable: false）不进账本：awaiting_input 不转 waiting_input，作答被拒', async () => {
  const h = await dispatchHarness()
  try {
    const d = await h.dispatched('m-1', '@zcode 问我', [ZCODE.comboRef])
    await h.emit(d.sessionId, { kind: 'status', state: 'running', ...at(1) })
    await h.emit(d.sessionId, { kind: 'input_request', requestId: 'perm_dup', prompt: '重复', answerable: false, ...at(2) })
    await h.emit(d.sessionId, { kind: 'status', state: 'awaiting_input', ...at(3) })
    assert.equal(observed(h, d.executionId), 'running')
    const r = await h.dispatch.answerInput({ executionId: d.executionId, requestId: 'perm_dup', action: 'decline' })
    assert.equal('code' in r ? r.code : 'answered', 'input_not_pending')
  } finally { await h.f.close() }
})

test('执行结束清空待作答：之后作答被拒', async () => {
  const h = await dispatchHarness()
  try {
    const { executionId, sessionId } = await waitingForInput(h)
    await h.emit(sessionId, { kind: 'turn_completed', ...at(9) })
    const r = await h.dispatch.answerInput({ executionId, requestId: 'perm_q', action: 'decline' })
    assert.equal('code' in r ? r.code : 'answered', 'input_not_pending')
  } finally { await h.f.close() }
})
