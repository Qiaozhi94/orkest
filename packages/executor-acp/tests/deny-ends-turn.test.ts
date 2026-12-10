/**
 * F040 T024 / FR-009 / AC-013 —— OpenCode 2.x 拒绝一次审批即以 `stopReason = cancelled` 结束本轮（continue_loop_on_deny 已删）。
 * 只有三条件同时成立才按正常结束结算并注明原因：Orkest 没发过 session/cancel、本轮至少一次拒绝、stopReason = cancelled；
 * 其余 cancelled（用户停止、无拒绝）仍按停止；计划不声明 `denyEndsTurn`（1.x）时一律照旧。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { openRunning } from './support/harness.ts'
import { PERMISSION_OPTIONS, tick } from './support/fake-agent.ts'

const NOTE = '审批被拒，本轮结束（OpenCode 2.x 拒绝后不继续）'

async function deniedThenCancelled(denyEndsTurn: boolean | undefined, options: { stop?: boolean; deny?: boolean } = {}) {
  const h = await openRunning(denyEndsTurn === true ? { denyEndsTurnNote: NOTE } : {})
  h.proc.update({ sessionUpdate: 'tool_call', toolCallId: 'c1', title: 'bash', kind: 'execute', status: 'pending' })
  const answer = h.proc.request('session/request_permission', { sessionId: 's', toolCall: { toolCallId: 'c1', title: 'echo X', kind: 'execute', status: 'pending', rawInput: {} }, options: PERMISSION_OPTIONS })
  const request = await h.until(e => e.kind === 'approval_request') as { requestId: string }
  if (options.deny !== false) await h.session.approve({ requestId: request.requestId, decision: 'deny', reason: 'no' })
  else await h.session.approve({ requestId: request.requestId, decision: 'allow', scope: 'session' })
  await answer
  h.proc.update({ sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: 'failed', rawOutput: { error: 'The user declined this tool call' } })
  if (options.stop === true) await h.session.stop()
  h.proc.respond('session/prompt', { stopReason: 'cancelled', usage: { inputTokens: 10, outputTokens: 2, totalTokens: 12 } })
  await h.until(e => e.kind === 'turn_completed')
  await tick(5)
  return h
}

test('F040 T024：2.x、本轮拒绝过、Orkest 没发 cancel、stopReason=cancelled → 正常结束（无 stopped、带用量、注明原因）', async () => {
  const h = await deniedThenCancelled(true)
  assert.equal(h.statuses().includes('stopped'), false)
  assert.deepEqual(h.statuses().slice(-1), ['idle'])
  const done = h.events.find(e => e.kind === 'turn_completed') as { usage?: unknown }
  assert.ok(done.usage !== undefined, '带用量')
  const note = h.events.find(e => e.kind === 'raw' && (e as { sourceType: string }).sourceType === 'orkest/turn-ended-by-deny') as { payload: { message: string } } | undefined
  assert.match(note?.payload.message ?? '', /审批被拒，本轮结束（OpenCode 2\.x 拒绝后不继续）/u)
  assert.equal(h.proc.requests('session/cancel').length, 0)
})

test('F040 T024：用户停止过 → 仍按停止（即使本轮有拒绝），不发「拒绝即结束」的注明', async () => {
  const h = await deniedThenCancelled(true, { stop: true })
  assert.ok(h.statuses().includes('stopped'))
  assert.equal(h.events.some(e => e.kind === 'raw' && (e as { sourceType: string }).sourceType === 'orkest/turn-ended-by-deny'), false)
})

test('F040 T024：本轮没有拒绝（允许过）→ cancelled 仍按停止', async () => {
  const h = await deniedThenCancelled(true, { deny: false })
  assert.ok(h.statuses().includes('stopped'))
})

test('F040 T024：计划不声明 denyEndsTurn（1.x）→ 照旧按停止', async () => {
  const h = await deniedThenCancelled(undefined)
  assert.ok(h.statuses().includes('stopped'))
})

test('F040-CODE-018：拒绝之后空闲超时（Orkest 判失败并取消）→ cancelled 仍按失败处理，不发「拒绝即结束」的注明', async () => {
  const h = await openRunning({ denyEndsTurnNote: NOTE, timeouts: { turnIdleMs: 60 } })
  h.proc.update({ sessionUpdate: 'tool_call', toolCallId: 'c1', title: 'bash', kind: 'execute', status: 'pending' })
  const answer = h.proc.request('session/request_permission', { sessionId: 's', toolCall: { toolCallId: 'c1', title: 'echo X', kind: 'execute', status: 'pending', rawInput: {} }, options: PERMISSION_OPTIONS })
  const request = await h.until(e => e.kind === 'approval_request') as { requestId: string }
  await h.session.approve({ requestId: request.requestId, decision: 'deny', reason: 'no' })
  await answer
  await h.until(e => e.kind === 'error' && (e as { code?: string }).code === 'protocol', 3000)
  h.proc.respond('session/prompt', { stopReason: 'cancelled' })
  await tick(20)
  assert.equal(h.events.some(e => e.kind === 'raw' && (e as { sourceType: string }).sourceType === 'orkest/turn-ended-by-deny'), false)
  assert.ok(h.proc.requests('session/cancel').length >= 1, '空闲超时由 Orkest 发了 cancel')
})
