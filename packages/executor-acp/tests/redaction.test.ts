/**
 * F007 T010 / FR-010 / AC-009 / DR-002 —— 按值脱敏：口令出现在工具输出、模型文本、原始报文、错误里时，发出的事件一律只见 `***`。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { REDACTED, StreamRedactor, createRedactor } from '../src/redact.ts'
import { openRunning } from './support/harness.ts'
import { waitFor } from './support/fake-agent.ts'

const SECRET = 'fake-redaction-canary-not-a-secret'

test('成员 bash 打印口令：tool_result / text / raw / error 里都只见 ***', async () => {
  const h = await openRunning({ redact: [SECRET] })
  h.proc.update({ sessionUpdate: 'tool_call', toolCallId: 'c1', title: 'bash', kind: 'execute', status: 'pending', rawInput: { command: 'printenv OPENCODE_SERVER_PASSWORD' } })
  h.proc.update({ sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: 'completed', rawOutput: { output: `${SECRET}\n` } })
  h.proc.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `口令是 ${SECRET}` } })
  h.proc.update({ sessionUpdate: 'something_new', echo: { [SECRET]: SECRET } })
  h.proc.send({ jsonrpc: '2.0', method: 'agent/error', params: { message: `leak ${SECRET}` } })
  h.proc.respond('session/prompt', { stopReason: 'end_turn', _meta: { note: SECRET } })
  await h.until(e => e.kind === 'turn_completed')
  await waitFor(() => h.events.some(e => e.kind === 'error'))
  const all = JSON.stringify(h.events)
  assert.equal(all.includes(SECRET), false, '任何事件里都不得出现口令原文')
  assert.ok(all.includes(REDACTED))
})

test('脱敏器：深拷贝、键与值都替换、不改原对象；过短的值不参与', () => {
  const redact = createRedactor([SECRET, 'abc'])
  const input = { a: [`x${SECRET}y`], [SECRET]: 1, n: 3, abc: 'abc' }
  const out = redact(input)
  assert.deepEqual(out, { a: ['x***y'], '***': 1, n: 3, abc: 'abc' })
  assert.equal(input.a[0], `x${SECRET}y`)
})

test('F007-CODE-001：口令被切进多个 agent_message_chunk / agent_thought_chunk 时，拼起来也不出现原文', async () => {
  const h = await openRunning({ redact: [SECRET] })
  const cut = [SECRET.slice(0, 7), SECRET.slice(7, 15), SECRET.slice(15)]
  h.proc.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `口令是 ${cut[0]}` } })
  h.proc.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: cut[1] } })
  h.proc.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `${cut[2]} 结束` } })
  h.proc.update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: `想 ${SECRET.slice(0, 20)}` } })
  h.proc.update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: `${SECRET.slice(20)} 完` } })
  h.proc.respond('session/prompt', { stopReason: 'end_turn' })
  await h.until(e => e.kind === 'turn_completed')
  const text = h.events.filter(e => e.kind === 'text').map(e => (e as { delta: string }).delta).join('')
  const thinking = h.events.filter(e => e.kind === 'thinking').map(e => (e as { delta: string }).delta).join('')
  assert.equal(text, '口令是 *** 结束')
  assert.equal(thinking, '想 *** 完')
  assert.equal(JSON.stringify(h.events).includes(SECRET.slice(0, 12)), false, '事件里连口令的长前缀都不得出现')
})

test('F007-CODE-001：bash 运行中的累积输出帧截在口令中间 → 已到的口令前缀同样脱敏', async () => {
  const h = await openRunning({ redact: [SECRET] })
  h.proc.update({ sessionUpdate: 'tool_call', toolCallId: 'c1', title: 'bash', kind: 'execute', status: 'pending' })
  h.proc.update({ sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: 'in_progress', rawOutput: { output: `PW=${SECRET.slice(0, 10)}` } })
  h.proc.update({ sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: 'completed', rawOutput: { output: `PW=${SECRET}\n` } })
  await h.until(e => e.kind === 'tool_result')
  assert.equal(JSON.stringify(h.events).includes(SECRET.slice(0, 10)), false)
})

test('F007-CODE-019：留存的尾巴在顺序边界（tool_use / turn_completed）之前下发，不丢字、不落到边界之后', async () => {
  const h = await openRunning({ redact: [SECRET] })
  // 以口令首字符结尾：该字符被留存，紧跟的边界事件必须先把它交出去。
  h.proc.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '先看 f' } })
  h.proc.update({ sessionUpdate: 'tool_call', toolCallId: 'c1', title: 'bash', kind: 'execute', status: 'pending' })
  h.proc.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '答案是 f' } })
  h.proc.respond('session/prompt', { stopReason: 'end_turn' })
  await h.until(e => e.kind === 'turn_completed')
  const kinds = h.events.filter(e => e.kind === 'text' || e.kind === 'tool_use' || e.kind === 'turn_completed')
    .map(e => (e.kind === 'text' ? `text:${(e as { delta: string }).delta}` : e.kind))
  assert.deepEqual(kinds, ['text:先看 ', 'text:f', 'tool_use', 'text:答案是 ', 'text:f', 'turn_completed'])
})

test('F007-CODE-021：边界插在口令中间——打码前缀之后的剩余后缀一并遮掉', async () => {
  const h = await openRunning({ redact: [SECRET] })
  h.proc.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `pw ${SECRET.slice(0, 20)}` } })
  h.proc.send({ jsonrpc: '2.0', method: 'agent/error', params: { message: 'boundary' } })
  h.proc.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `${SECRET.slice(20)} done` } })
  h.proc.respond('session/prompt', { stopReason: 'end_turn' })
  await h.until(e => e.kind === 'turn_completed')
  const text = h.events.filter(e => e.kind === 'text').map(e => (e as { delta: string }).delta).join('')
  assert.equal(text, 'pw *** done')
  assert.equal(JSON.stringify(h.events).includes(SECRET.slice(20)), false, '口令后缀不得以原文下发')
})

test('F007-CODE-021：流式脱敏器的续接——短前缀之后的后缀替换为 ***；分块续接先收着；走偏原样交还', () => {
  const short = new StreamRedactor([SECRET])
  assert.equal(short.push('pw fake'), 'pw ')
  assert.equal(short.flush(), 'fake', '不足 6 个字符的前缀照常交出')
  assert.equal(short.push(`${SECRET.slice(4, 10)}`), '', '续接的一部分先收着')
  assert.equal(short.push(`${SECRET.slice(10)}!`), '***!')

  const masked = new StreamRedactor([SECRET])
  assert.equal(masked.push(`x ${SECRET.slice(0, 7)}`), 'x ')
  assert.equal(masked.flush(), REDACTED)
  assert.equal(masked.push(`${SECRET.slice(7, 9)}`), '')
  assert.equal(masked.flush(), '', '已打码的口令再遇边界：收着的续接直接丢弃')
  assert.equal(masked.push(`${SECRET.slice(9)} ok`), ' ok')

  const astray = new StreamRedactor([SECRET])
  astray.push(`x ${SECRET.slice(0, 7)}`)
  astray.flush()
  assert.equal(astray.push(SECRET.slice(7, 9)), '')
  assert.equal(astray.push('ZZ 普通文本'), `${SECRET.slice(7, 9)}ZZ 普通文本`, '走偏即原样交还收着的文本')
})
