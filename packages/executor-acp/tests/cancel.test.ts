/**
 * F007 T011 / FR-006 / AC-002 —— 停止与取消口径（固件：e-cancel，CLI 事后把被中止的工具报成 completed、用量报 0）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { openRunning, openSession } from './support/harness.ts'
import { HANG, waitFor } from './support/fake-agent.ts'

const TOOL = { sessionUpdate: 'tool_call', toolCallId: 'call_00_mrxvwScbVQ7qx5EDwCcR6434', title: 'bash', kind: 'execute', status: 'pending', rawInput: {} }

test('停止：session/cancel；未到终态的工具记 cancelled（CLI 的 completed 只进 raw）；turn_completed 不带用量；状态 stopped', async () => {
  const h = await openRunning()
  h.proc.update(TOOL)
  h.proc.update({ sessionUpdate: 'tool_call_update', toolCallId: TOOL.toolCallId, status: 'in_progress', kind: 'execute', title: 'sleep 30; echo NEVER' })
  await h.until(e => e.kind === 'tool_use')
  await h.session.stop()
  await waitFor(() => h.proc.requests('session/cancel').length === 1)
  assert.equal(h.proc.requests('session/cancel')[0]?.id, undefined, 'cancel 是通知')
  h.proc.update({ sessionUpdate: 'tool_call_update', toolCallId: TOOL.toolCallId, status: 'completed', title: 'sleep 30; echo NEVER', content: [{ type: 'content', content: { type: 'text', text: '(no output)' } }] })
  h.proc.update({ sessionUpdate: 'usage_update', used: 0, size: 1000000, cost: { amount: 0, currency: 'USD' } })
  h.proc.respond('session/prompt', { stopReason: 'cancelled', usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 }, _meta: {} })
  const done = await h.until(e => e.kind === 'turn_completed')
  assert.equal('usage' in done, false, '该轮用量未知，不照抄 CLI 的 0')
  const results = h.events.filter(e => e.kind === 'tool_result') as { status?: string }[]
  assert.deepEqual(results.map(r => r.status), ['cancelled'])
  assert.deepEqual(h.statuses().slice(-1), ['stopped'])
})

test('拒绝审批后的 end_turn 不是停止：工具 failed、状态 idle、用量照常', async () => {
  const h = await openRunning()
  h.proc.update(TOOL)
  h.proc.update({ sessionUpdate: 'tool_call_update', toolCallId: TOOL.toolCallId, status: 'failed', rawOutput: { error: 'The user rejected permission to use this specific tool call.' } })
  h.proc.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'REJECTED_OK' } })
  h.proc.respond('session/prompt', { stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 2, totalTokens: 12 } })
  const done = await h.until(e => e.kind === 'turn_completed')
  assert.deepEqual((done as { usage?: unknown }).usage, { inputTokens: 10, outputTokens: 2, totalTokens: 12 })
  assert.deepEqual((h.events.filter(e => e.kind === 'tool_result') as { status?: string }[]).map(r => r.status), ['failed'])
  assert.deepEqual(h.statuses().slice(-1), ['idle'])
})

test('停止与自然结束竞争：停止后回执以 end_turn 到达，仍按停止结算且只结算一次', async () => {
  const h = await openRunning()
  await h.session.stop()
  h.proc.respond('session/prompt', { stopReason: 'end_turn', usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } })
  const done = await h.until(e => e.kind === 'turn_completed')
  assert.equal('usage' in done, false)
  await new Promise(resolve => { setTimeout(resolve, 20) })
  assert.equal(h.events.filter(e => e.kind === 'turn_completed').length, 1)
  assert.deepEqual(h.statuses().slice(-1), ['stopped'])
})

test('无进展预算：首轮无响应 → protocol、session/cancel；取消后仍无回执 → 回收进程（NFR-001）', async () => {
  const h = await openRunning({ timeouts: { turnIdleMs: 40, cancelMs: 40 } })
  const error = await h.until(e => e.kind === 'error')
  assert.equal((error as { code: string }).code, 'protocol')
  assert.match((error as { message: string }).message, /无任何进展/u)
  await waitFor(() => h.proc.requests('session/cancel').length === 1)
  await waitFor(() => h.proc.terminated > 0)
  await h.until(e => e.kind === 'status' && e.state === 'exited')
})

test('等用户审批期间不计无进展', async () => {
  const h = await openRunning({ timeouts: { turnIdleMs: 30, cancelMs: 30 } })
  void h.proc.request('session/request_permission', { sessionId: 's', toolCall: { toolCallId: 'c', title: 'rm -rf x', kind: 'execute' }, options: [{ optionId: 'once', kind: 'allow_once', name: 'Allow once' }, { optionId: 'reject', kind: 'reject_once', name: 'Reject' }] })
  await h.until(e => e.kind === 'approval_request')
  await new Promise(resolve => { setTimeout(resolve, 120) })
  assert.equal(h.events.some(e => e.kind === 'error'), false)
})

test('进程在轮次中退出：error{process_exit} + exited，事件流结束', async () => {
  const h = await openRunning()
  h.proc.die(137)
  await h.until(e => e.kind === 'status' && e.state === 'exited')
  assert.ok(h.events.some(e => e.kind === 'error' && e.code === 'process_exit'))
  await assert.rejects(h.session.continue('x'), (error: { code?: string }) => error.code === 'process_exit')
})

test('F007-CODE-015：成员 stderr 持续消费，退出时脱敏后的尾部进 process_exit 消息与 raw{orkest/stderr-tail}', async () => {
  const secret = 'fake-stderr-canary-not-a-secret'
  const h = await openRunning({ redact: [secret] })
  for (let i = 0; i < 30; i += 1) h.proc.err(`noise ${String(i)}`)
  h.proc.err(`fatal: provider auth failed (${secret})`)
  await new Promise(resolve => { setTimeout(resolve, 10) })
  h.proc.die(1)
  const exit = await h.until(e => e.kind === 'error' && e.code === 'process_exit') as { message: string }
  assert.match(exit.message, /stderr 尾部：.*fatal: provider auth failed \(\*\*\*\)/u)
  assert.equal(exit.message.includes('noise 0'), false, '只附最后几行')
  const tail = await h.until(e => e.kind === 'raw' && e.sourceType === 'orkest/stderr-tail') as { payload: { lines: string[] } }
  assert.equal(tail.payload.lines.length, 20, '只留尾部 20 行')
  assert.equal(JSON.stringify(h.events).includes(secret), false)
})

test('F007-CODE-015：握手失败时 stderr 尾部进失败原因', async () => {
  const h = openSession({ configure: proc => { proc.handlers.set('initialize', () => { proc.err('Error: config parse failed at opencode.json:3'); return { __error: { code: -32603, message: 'boom' } } }) } })
  const error = await h.until(e => e.kind === 'error' && e.code === 'protocol') as { message: string }
  assert.match(error.message, /config parse failed/u)
})

test('启动期退出：握手未完成进程就退出，失败事件（带退出码与 stderr 尾部）先于 exited 发出，不被关队列吞掉', async () => {
  const h = openSession({ configure: proc => { proc.handlers.set('initialize', () => { proc.err('error: unknown option --pure'); setTimeout(() => { proc.die(2) }, 5); return HANG }) } })
  await h.until(e => e.kind === 'status' && e.state === 'exited')
  const failure = h.events.findIndex(e => e.kind === 'error' && e.code === 'process_exit')
  const exited = h.events.findIndex(e => e.kind === 'status' && e.state === 'exited')
  assert.ok(failure >= 0 && failure < exited, `process_exit@${String(failure)} 必须早于 exited@${String(exited)}`)
  const message = (h.events[failure] as { message: string }).message
  assert.match(message, /启动/u)
  assert.match(message, /exit code 2/u)
  assert.match(message, /unknown option --pure/u)
})

test('回归（旅程 J1 发现）：停止时 status:stopped 先于 turn_completed——会话日志与 Core 在第一个终态关轮，反序会把停止记成完成', async () => {
  const h = await openRunning()
  await h.session.stop()
  h.proc.respond('session/prompt', { stopReason: 'cancelled' })
  await h.until(e => e.kind === 'turn_completed')
  const stopped = h.events.findIndex(e => e.kind === 'status' && e.state === 'stopped')
  const done = h.events.findIndex(e => e.kind === 'turn_completed')
  assert.ok(stopped >= 0 && stopped < done, `stopped@${String(stopped)} 必须早于 turn_completed@${String(done)}`)
})

test('F007-CODE-009：有在途工具时停止的完整顺序——tool_result{cancelled} → status:stopped → turn_completed（停止是第一个终态）', async () => {
  const h = await openRunning()
  h.proc.update({ sessionUpdate: 'tool_call', toolCallId: 'c9', title: 'bash', kind: 'execute', status: 'pending' })
  await h.until(e => e.kind === 'tool_use')
  await h.session.stop()
  h.proc.respond('session/prompt', { stopReason: 'cancelled' })
  await h.until(e => e.kind === 'turn_completed')
  const idx = (pred: (e: (typeof h.events)[number]) => boolean) => h.events.findIndex(pred)
  const result = idx(e => e.kind === 'tool_result' && (e as { status?: string }).status === 'cancelled')
  const stopped = idx(e => e.kind === 'status' && e.state === 'stopped')
  const done = idx(e => e.kind === 'turn_completed')
  assert.ok(result >= 0 && result < stopped && stopped < done, `顺序：result@${String(result)} stopped@${String(stopped)} done@${String(done)}`)
})
