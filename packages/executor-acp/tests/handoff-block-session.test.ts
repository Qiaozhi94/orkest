/**
 * F040 T027 / FR-011 / AC-015 —— 2.x 文本交接通道（会话层）：不挂 MCP 桩、可用性带 `channel: text_block`；
 * 本轮正常结束时只对**最后一段** assistant 正文（`agent_message_chunk`，按 messageId 分段、遇工具调用断段）解析交接块，
 * 通过 → `onHostToolCall({ via: 'observed', source: 'text_block' })` 且先于 `turn_completed`；不通过 → 诊断（只带原因，不带正文）。
 * 反例：块在前一段 / 前一条消息里、块在工具输出里、轮次被停止、上一轮残留。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { HANDOFF_BLOCK_CLOSE, HANDOFF_BLOCK_OPEN, HOST_TOOLS_SOURCE_TYPE } from '@qiaozhi/orkest-contracts'
import type { ExecutorEvent } from '@qiaozhi/orkest-contracts'

import type { AdapterHostToolCall } from '../src/types.ts'
import { openRunning } from './support/harness.ts'
import type { Harness } from './support/harness.ts'
import { tick, waitFor } from './support/fake-agent.ts'

const SCHEMA = {
  type: 'object',
  properties: { action: { type: 'string', enum: ['next', 'done'] }, reason: { type: 'string' }, instruction: { type: 'string' } },
  required: ['action', 'reason'],
  additionalProperties: false,
}
const ARGS = { action: 'done', reason: '已完成' }
const BLOCK = `${HANDOFF_BLOCK_OPEN}${JSON.stringify(ARGS)}${HANDOFF_BLOCK_CLOSE}`
const VERDICT = 'orkest/handoff-block'

async function open(): Promise<{ h: Harness; calls: { call: AdapterHostToolCall; eventsBefore: readonly ExecutorEvent[] }[] }> {
  const calls: { call: AdapterHostToolCall; eventsBefore: readonly ExecutorEvent[] }[] = []
  const box: { h?: Harness } = {}
  const h = await openRunning({ textHandoff: { names: ['handoff'], schema: SCHEMA, onCall: async call => { calls.push({ call, eventsBefore: [...box.h?.events ?? []] }); return { ok: true, text: '' } } } })
  box.h = h
  return { h, calls }
}
const say = (h: Harness, text: string, messageId = 'msg_1'): void => { h.proc.update({ sessionUpdate: 'agent_message_chunk', messageId, content: { type: 'text', text } }) }
async function end(h: Harness, stopReason = 'end_turn'): Promise<void> {
  const before = h.events.filter(e => e.kind === 'turn_completed').length
  h.proc.respond('session/prompt', { stopReason })
  await waitFor(() => h.events.filter(e => e.kind === 'turn_completed').length > before)
  await tick(5)
}
const verdicts = (h: Harness) => h.events.filter(e => e.kind === 'raw' && e.sourceType === VERDICT) as { payload: Record<string, unknown> }[]
/** 结论为 rejected 的事件（原「不合格」诊断）。 */
const invalids = (h: Harness) => verdicts(h).filter(v => v.payload['verdict'] === 'rejected')

test('F040 T027：文本通道不挂 MCP 桩；就绪报可用性 { available: [handoff], channel: text_block }；hostToolsDeclared = [handoff]', async () => {
  const { h } = await open()
  assert.deepEqual(h.proc.requests('session/new')[0]?.params?.['mcpServers'], [])
  const availability = h.events.find(e => e.kind === 'raw' && e.sourceType === HOST_TOOLS_SOURCE_TYPE) as { payload: unknown }
  assert.deepEqual(availability.payload, { available: ['handoff'], channel: 'text_block' })
  assert.deepEqual(h.session.hostToolsDeclared, ['handoff'])
  assert.equal(h.session.hostToolChannel, 'text_block', 'T031：共享层 opened() 同步记下拉起计划的通道')
})

test('F040 T027：末尾合格交接块（分多片到达）→ observed / text_block 调用一次，先于 turn_completed', async () => {
  const { h, calls } = await open()
  say(h, '做完了。\n\n')
  say(h, BLOCK.slice(0, 20))
  say(h, `${BLOCK.slice(20)}\n`)
  await end(h)
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0]!.call, { toolName: 'handoff', args: ARGS, via: 'observed', source: 'text_block' })
  assert.equal(calls[0]!.eventsBefore.some(e => e.kind === 'turn_completed'), false, '调用先于 turn_completed（Core 按在途 handoff 等受理）')
  assert.deepEqual(invalids(h), [])
})

test('F040 T027 反例：块在工具调用之前的那段正文里（之后还有一段）→ 不认', async () => {
  const { h, calls } = await open()
  say(h, `先给出：${BLOCK}`)
  h.proc.update({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'read', kind: 'read', status: 'pending' })
  h.proc.update({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed', rawOutput: { output: 'x' } })
  say(h, '再补一句。', 'msg_1')
  await end(h)
  assert.equal(calls.length, 0)
  assert.deepEqual(invalids(h), [], '最后一段只有「再补一句。」：没有块，也不报不合格')
})

test('F040 T027 反例：块写完后又调用工具、之后没有正文 → 不认（最后一段为空）', async () => {
  const { h, calls } = await open()
  say(h, BLOCK)
  h.proc.update({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'read', kind: 'read', status: 'pending' })
  h.proc.update({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed', rawOutput: { output: 'x' } })
  await end(h)
  assert.equal(calls.length, 0)
})

test('F040 T027 反例：块只出现在工具输出里 → 不认（工具输出不是 assistant 正文）', async () => {
  const { h, calls } = await open()
  say(h, '读了一个文件。')
  h.proc.update({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'read', kind: 'read', status: 'pending' })
  h.proc.update({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: BLOCK } }], rawOutput: { output: BLOCK } })
  await end(h)
  assert.equal(calls.length, 0)
  assert.deepEqual(invalids(h), [])
})

test('F040 T027 反例：块在前一条消息里、最后一条消息没有块 → 不认', async () => {
  const { h, calls } = await open()
  say(h, BLOCK, 'msg_1')
  say(h, '另一条消息。', 'msg_2')
  await end(h)
  assert.equal(calls.length, 0)
})

test('F040 T027：不合格的块 → 不上报，发诊断（只有原因，不带正文）', async () => {
  const { h, calls } = await open()
  say(h, `正文秘密\n${HANDOFF_BLOCK_OPEN}{"action":"later","reason":"x"}${HANDOFF_BLOCK_CLOSE}`)
  await end(h)
  assert.equal(calls.length, 0)
  const diag = invalids(h)
  assert.equal(diag.length, 1)
  assert.deepEqual(Object.keys(diag[0]!.payload).sort(), ['reason', 'verdict'])
  assert.match(String(diag[0]!.payload['reason']), /action 不在可选值/u)
  assert.doesNotMatch(JSON.stringify(diag[0]!.payload), /正文秘密/u)
})

test('F040 T027：用户停止的轮次 → 不解析；下一轮不沿用上一轮残留', async () => {
  const { h, calls } = await open()
  say(h, BLOCK)
  await h.session.stop()
  await end(h, 'cancelled')
  assert.equal(calls.length, 0)
  await h.session.continue('再来')
  await waitFor(() => h.proc.requests('session/prompt').length === 2)
  say(h, '没有块。', 'msg_9')
  await end(h)
  assert.equal(calls.length, 0)
})

test('F040 T027：没有文本通道（1.x / 工具通道）→ 同样的块不解析', async () => {
  const h = await openRunning({})
  say(h, BLOCK)
  await end(h)
  assert.equal(h.events.some(e => e.kind === 'raw' && e.sourceType === VERDICT), false)
  assert.equal(h.events.some(e => e.kind === 'raw' && e.sourceType === HOST_TOOLS_SOURCE_TYPE), false)
  assert.equal(h.session.hostToolChannel, undefined)
})

test('F040-CODE-006：每轮正常结束都给结论，且先于 turn_completed——合格 accepted、没有块 none；停止的轮次不给', async () => {
  const { h } = await open()
  say(h, `做完了。\n${BLOCK}`)
  await end(h)
  const first = h.events.findIndex(e => e.kind === 'raw' && e.sourceType === VERDICT)
  assert.deepEqual(verdicts(h).map(v => v.payload), [{ verdict: 'accepted' }])
  assert.ok(first < h.events.findIndex(e => e.kind === 'turn_completed'), '结论先于 turn_completed')
  await h.session.continue('再来')
  await waitFor(() => h.proc.requests('session/prompt').length === 2)
  say(h, '没有块。', 'msg_2')
  await end(h)
  assert.deepEqual(verdicts(h).map(v => v.payload), [{ verdict: 'accepted' }, { verdict: 'none' }])
  await h.session.continue('第三轮')
  await waitFor(() => h.proc.requests('session/prompt').length === 3)
  say(h, BLOCK, 'msg_3')
  await h.session.stop()
  await end(h, 'cancelled')
  assert.equal(verdicts(h).length, 2, '停止的轮次不解析、不给结论')
})
