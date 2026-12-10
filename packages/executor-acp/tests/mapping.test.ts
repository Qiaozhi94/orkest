/**
 * F007 T009 / FR-005 / AC-005 —— ACP → ExecutorEvent 映射（固件取自 d-append、gate-p4 的真实报文）。
 *
 * 锁住：轮次用量只取 `session/prompt` 回执的三个字段（缓存读、思考进 raw）；`usage_update` 只进 raw；
 * `agent/error` → error；未知更新种类走 raw（SDK 校验会丢它，故通知在进 SDK 前截获）；
 * 未声明能力的 `fs/*`、`terminal/*`、提问与未知方法一律立即 -32601。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { openRunning } from './support/harness.ts'
import { waitFor } from './support/fake-agent.ts'

// d-append 真实报文：本轮 input 135 / output 11 / total 46226 / cached 46080；同轮 usage_update.used = 46215。
const USAGE_UPDATE = { sessionUpdate: 'usage_update', used: 46215, size: 1000000, cost: { amount: 0.00713454, currency: 'USD' } }
const PROMPT_RESULT = { stopReason: 'end_turn', usage: { inputTokens: 135, outputTokens: 11, totalTokens: 46226, cachedReadTokens: 46080 }, _meta: {} }

test('用量：turn_completed 只取回执的三个字段；usage_update 与缓存读只出现在 raw', async () => {
  const h = await openRunning()
  h.proc.update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '想' } })
  h.proc.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'TURN1_DONE' } })
  h.proc.update(USAGE_UPDATE)
  h.proc.respond('session/prompt', PROMPT_RESULT)
  const done = await h.until(e => e.kind === 'turn_completed')
  assert.deepEqual((done as { usage?: unknown }).usage, { inputTokens: 135, outputTokens: 11, totalTokens: 46226 })
  assert.ok(h.events.some(e => e.kind === 'thinking' && e.delta === '想'))
  assert.ok(h.events.some(e => e.kind === 'text' && e.delta === 'TURN1_DONE'))
  const usageRaw = h.events.find(e => e.kind === 'raw' && e.sourceType === 'usage_update')
  assert.deepEqual((usageRaw as { payload: unknown }).payload, USAGE_UPDATE)
  const promptRaw = h.events.find(e => e.kind === 'raw' && e.sourceType === 'session/prompt') as { payload: { usage: { cachedReadTokens: number } } }
  assert.equal(promptRaw.payload.usage.cachedReadTokens, 46080, '缓存读进 raw，不进轮次用量')
  assert.ok(!JSON.stringify((done as { usage?: unknown }).usage).includes('46215'), '上下文占用不是轮次用量')
  // F014 T016：上下文占用单独放在 context 字段（取自 usage_update），不混进 usage。
  assert.equal((done as { context?: { used: number } }).context?.used, USAGE_UPDATE.used)
  assert.deepEqual(h.statuses().slice(-1), ['idle'])
})

test('agent/error 通知 → error；未知 sessionUpdate 种类原样走 raw（不被 SDK 校验吞掉）', async () => {
  const h = await openRunning()
  h.proc.send({ jsonrpc: '2.0', method: 'agent/error', params: { message: 'provider overloaded' } })
  h.proc.update({ sessionUpdate: 'weird_future_update', x: 1 })
  await h.until(e => e.kind === 'raw' && e.sourceType === 'weird_future_update')
  const error = await h.until(e => e.kind === 'error')
  assert.match((error as { message: string }).message, /provider overloaded/u)
})

test('工具：tool_call → tool_use（名取首帧标题）；终态 → tool_result 带 status；非终态更新进 raw', async () => {
  const h = await openRunning()
  h.proc.update({ sessionUpdate: 'tool_call', toolCallId: 'call_1', title: 'bash', kind: 'execute', status: 'pending', rawInput: {} })
  h.proc.update({ sessionUpdate: 'tool_call_update', toolCallId: 'call_1', status: 'in_progress', kind: 'execute', title: 'echo hi', rawInput: { command: 'echo hi' } })
  h.proc.update({ sessionUpdate: 'tool_call_update', toolCallId: 'call_1', status: 'completed', title: 'echo hi', rawOutput: { output: 'hi' } })
  h.proc.update({ sessionUpdate: 'tool_call', toolCallId: 'call_2', title: 'write', kind: 'edit', status: 'pending' })
  h.proc.update({ sessionUpdate: 'tool_call_update', toolCallId: 'call_2', status: 'failed', rawOutput: { error: 'rejected' } })
  await waitFor(() => h.events.filter(e => e.kind === 'tool_result').length === 2)
  const use = h.events.find(e => e.kind === 'tool_use') as { name: string; callId: string }
  assert.deepEqual([use.name, use.callId], ['bash', 'call_1'])
  const results = h.events.filter(e => e.kind === 'tool_result') as { callId: string; status?: string; output: unknown }[]
  assert.deepEqual(results.map(r => [r.callId, r.status]), [['call_1', 'completed'], ['call_2', 'failed']])
  assert.deepEqual(results[0]?.output, { output: 'hi' })
  assert.ok(h.events.some(e => e.kind === 'raw' && e.sourceType === 'tool_call_update'))
})

test('反向请求：fs/write_text_file（gate-p4：OpenCode 放行 edit 后仍会发）、fs/read、terminal/*、提问、未知方法一律立即 -32601', async () => {
  const h = await openRunning()
  const probes: [string, Record<string, unknown>][] = [
    ['fs/write_text_file', { sessionId: 's', path: '/tmp/probe.txt', content: 'ORKEST_EDIT_PROBE' }],
    ['fs/read_text_file', { sessionId: 's', path: '/tmp/probe.txt' }],
    ['terminal/create', { sessionId: 's', command: 'ls' }],
    ['terminal/output', { sessionId: 's', terminalId: 't' }],
    ['elicitation/create', { sessionId: 's', mode: 'form', message: 'q', requestedSchema: { type: 'object', properties: {} } }],
    ['vendor/whatever', {}],
  ]
  for (const [method, params] of probes) {
    const answer = await h.proc.request(method, params)
    assert.equal(answer.error?.code, -32601, `${method} 必须回 -32601，实得 ${JSON.stringify(answer)}`)
  }
})

test('握手声明 fs / terminal 为 false；session/new 带 cwd 与 mcpServers', async () => {
  const h = await openRunning()
  const init = h.proc.requests('initialize')[0]
  assert.deepEqual(init?.params, { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } })
  assert.deepEqual(h.proc.requests('session/new')[0]?.params, { cwd: '/work/space', mcpServers: [] })
})
