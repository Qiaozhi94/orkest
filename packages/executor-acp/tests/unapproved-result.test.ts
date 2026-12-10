/**
 * F041 T011 —— 逐次审批的运行期闸（`AcpLaunchPlan.unapprovedResult`，协议层通用、不认 agent 名）。
 *
 * 判定点只在**结果帧**（`tool_call_update` 到终态或带输出正文）：此前收到过同一 `toolCallId` 的 `request_permission` 即放过；
 * 没收到且档案判它该问 → 本轮以 protocol 结算并结束进程，只报一次错（不再叠 process_exit）。`tool_call` 帧不判（正常顺序就是
 * `tool_call` → `request_permission` → `tool_call_update`）；停止中的轮次不判（被中止的工具可能还没来得及问）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { openRunning } from './support/harness.ts'
import { PERMISSION_OPTIONS, waitFor } from './support/fake-agent.ts'

const guard = (call: { readonly title?: string }): string | undefined => (call.title === 'bash' ? '逐次审批未生效' : undefined)
const CALL = { sessionUpdate: 'tool_call', toolCallId: 'c1', title: 'bash', kind: 'execute', status: 'in_progress', rawInput: { command: 'echo HI' } }
const RESULT = { sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'HI' } }] }

test('正常顺序 tool_call → request_permission → 结果：不报错（tool_call 帧本身不判）', async () => {
  const h = await openRunning({ unapprovedResult: guard })
  h.proc.update(CALL)
  const answer = h.proc.request('session/request_permission', { sessionId: 's', toolCall: { toolCallId: 'c1' }, options: PERMISSION_OPTIONS })
  const card = await h.until(e => e.kind === 'approval_request') as { requestId: string }
  await h.session.approve({ requestId: card.requestId, decision: 'allow' })
  await answer
  h.proc.update(RESULT)
  h.proc.respond('session/prompt', { stopReason: 'end_turn' })
  await h.until(e => e.kind === 'turn_completed')
  assert.equal(h.events.some(e => e.kind === 'error'), false)
  assert.equal(h.proc.terminated, 0)
})

test('非结果帧不判（F041-CODE-002）：request_permission 之前的进度帧（in_progress、无 content / 空 content、无 rawOutput）不报 protocol，问过之后的结果照常放过', async () => {
  const h = await openRunning({ unapprovedResult: guard })
  h.proc.update(CALL)
  h.proc.update({ sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: 'in_progress' })
  h.proc.update({ sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: 'in_progress', content: [] })
  const answer = h.proc.request('session/request_permission', { sessionId: 's', toolCall: { toolCallId: 'c1' }, options: PERMISSION_OPTIONS })
  const card = await h.until(e => e.kind === 'approval_request') as { requestId: string }
  await h.session.approve({ requestId: card.requestId, decision: 'allow' })
  await answer
  h.proc.update(RESULT)
  h.proc.respond('session/prompt', { stopReason: 'end_turn' })
  await h.until(e => e.kind === 'turn_completed')
  assert.equal(h.events.some(e => e.kind === 'error'), false, '进度帧不是结果帧，不判')
  assert.equal(h.proc.terminated, 0)
})

test('没问就有结果：protocol 一次、本轮结算、结束进程；不叠 process_exit', async () => {
  const h = await openRunning({ unapprovedResult: guard })
  h.proc.update(CALL)
  h.proc.update(RESULT)
  await waitFor(() => h.proc.terminated > 0)
  await h.until(e => e.kind === 'status' && e.state === 'exited')
  const errors = h.events.filter(e => e.kind === 'error') as { code: string; message: string }[]
  assert.deepEqual(errors.map(e => e.code), ['protocol'])
  assert.match(errors[0]?.message ?? '', /逐次审批未生效（toolCallId c1）/u)
})

test('带输出正文的进行中帧也是结果帧；档案不判的工具、停止中的轮次、没给闸都不报错', async () => {
  const early = await openRunning({ unapprovedResult: guard })
  early.proc.update(CALL)
  early.proc.update({ sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: 'in_progress', content: [{ type: 'content', content: { type: 'text', text: 'partial' } }] })
  await waitFor(() => early.proc.terminated > 0)

  const other = await openRunning({ unapprovedResult: guard })
  other.proc.update({ ...CALL, title: 'read' })
  other.proc.update(RESULT)
  other.proc.respond('session/prompt', { stopReason: 'end_turn' })
  await other.until(e => e.kind === 'turn_completed')
  assert.equal(other.events.some(e => e.kind === 'error'), false)

  const stopping = await openRunning({ unapprovedResult: guard })
  stopping.proc.update(CALL)
  await stopping.session.stop()
  stopping.proc.update({ sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: 'failed', content: [{ type: 'content', content: { type: 'text', text: 'Error: tool call aborted' } }] })
  stopping.proc.respond('session/prompt', { stopReason: 'cancelled' })
  await stopping.until(e => e.kind === 'turn_completed')
  assert.equal(stopping.events.some(e => e.kind === 'error'), false, '停止中的轮次不判')

  const none = await openRunning()
  none.proc.update(CALL)
  none.proc.update(RESULT)
  none.proc.respond('session/prompt', { stopReason: 'end_turn' })
  await none.until(e => e.kind === 'turn_completed')
  assert.equal(none.events.some(e => e.kind === 'error'), false)
})
