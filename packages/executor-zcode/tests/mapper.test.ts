/**
 * F008 FR-004 / AC-001 / AC-012 —— `session/event` → `ExecutorEvent` 映射（固件取自门前探针与 R-001 证据）：
 * 思考 / 文本分流；工具完整生命周期；结果终态按 `result.success`（#28：失败的工具不落成成功）；入参省略时用 `tool_call` 缓存、
 * 没有才要求补取；`ReadSessionContext` 在工具执行前即判隔离失效；`turn.completed` 给用量与轮次结束；本轮主模型取 `role: main`。
 */
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'

import { isToolInputUnavailable } from '@qiaozhi/orkest-contracts'
import type { ExecutorEventDraft } from '@qiaozhi/orkest-contracts'

import { INPUT_UNAVAILABLE, ZcodeEventMapper, approvalKindOf, findToolInput } from '../src/mapper.ts'
import type { MappedEvent, ZcodeSessionEvent } from '../src/mapper.ts'
import { evidenceEvents } from './support/fake-zcode.ts'
import { harness, openReady } from './support/harness.ts'

function replay(name: string): { mapped: MappedEvent[]; drafts: ExecutorEventDraft[] } {
  const mapper = new ZcodeEventMapper()
  const mapped = evidenceEvents(name).map(e => mapper.map(e as unknown as ZcodeSessionEvent))
  return { mapped, drafts: mapped.flatMap(m => m.drafts) }
}

test('审批轮（zcode-c-approval）：思考 → 工具声明带完整入参 → 结果 completed → 文本 → turn_completed 带用量', () => {
  const { mapped, drafts } = replay('zcode-c-approval.log')
  const kinds = drafts.filter(d => d.kind !== 'raw').map(d => d.kind)
  assert.deepEqual(kinds, ['thinking', 'thinking', 'thinking', 'tool_use', 'tool_result', 'text', 'turn_completed'])
  const use = drafts.find(d => d.kind === 'tool_use')
  assert.ok(use?.kind === 'tool_use')
  assert.equal(use.name, 'Write')
  // scheduled 帧 inputOmitted：入参取自先到的 model.streaming{tool_call}，不要求补取。
  assert.deepEqual(use.input, { file_path: '/tmp/orkest-zcode-l2lRN3/probe-write.txt', content: 'HELLO_ORKEST' })
  assert.equal(mapped.some(m => m.needsInput !== undefined), false)
  const result = drafts.find(d => d.kind === 'tool_result')
  assert.ok(result?.kind === 'tool_result')
  assert.equal(result.status, 'completed')
  const done = drafts.find(d => d.kind === 'turn_completed')
  assert.ok(done?.kind === 'turn_completed')
  assert.deepEqual(done.usage, { inputTokens: 35895, outputTokens: 68, totalTokens: 35963 })
  assert.equal(mapped.at(-1)?.turnEnd, 'completed')
  assert.ok(mapped.some(m => m.mainModel === 'bigmodel/glm-5.2'))
})

test('结果终态：success=false → failed，非布尔 → 不填（同一输出两种终态可区分，#28）', () => {
  const mapper = new ZcodeEventMapper()
  const out = (callId: string, result: unknown): ExecutorEventDraft | undefined => {
    mapper.map({ type: 'tool.updated', payload: { kind: 'scheduled', toolCallId: callId, toolName: 'Bash', input: { command: 'false' } } })
    return mapper.map({ type: 'tool.updated', payload: { kind: 'result', toolCallId: callId, result } }).drafts.find(d => d.kind === 'tool_result')
  }
  const failed = out('c1', { success: false, content: 'exit 1' })
  const ok = out('c2', { success: true, content: 'exit 1' })
  const unknown = out('c3', { content: 'exit 1' })
  assert.ok(failed?.kind === 'tool_result' && ok?.kind === 'tool_result' && unknown?.kind === 'tool_result')
  assert.equal(failed.status, 'failed')
  assert.equal(ok.status, 'completed')
  assert.equal('status' in unknown, false)
})

test('tool.updated{error}（手写帧，覆盖去重与先于声明）→ tool_result failed，输出是 error 对象；之后再来的 result 进 raw', () => {
  const mapper = new ZcodeEventMapper()
  mapper.map({ type: 'tool.updated', payload: { kind: 'scheduled', toolCallId: 'e1', toolName: 'Read', input: { file_path: '/nonexistent/missing.txt' } } })
  const error = { type: 'tool_execution_failed', message: 'File does not exist.', code: 'TOOL_EXECUTION_FAILED', detail: 'code=read_file_not_found' }
  const settled = mapper.map({ type: 'tool.updated', payload: { kind: 'error', toolCallId: 'e1', error } }).drafts
  assert.deepEqual(settled, [{ kind: 'tool_result', callId: 'e1', output: error, status: 'failed' }])
  const again = mapper.map({ type: 'tool.updated', payload: { kind: 'result', toolCallId: 'e1', result: { success: true } } })
  assert.deepEqual(again.drafts.map(d => d.kind), ['raw'])
  // 先于声明到达（只有 tool_call 缓存过入参）：先补声明、再结算。
  mapper.map({ type: 'model.streaming', payload: { kind: 'tool_call', toolCallId: 'e2', toolName: 'Read', input: { file_path: '/x' } } })
  const early = mapper.map({ type: 'tool.updated', payload: { kind: 'error', toolCallId: 'e2', error } }).drafts
  assert.deepEqual(early.filter(d => d.kind === 'tool_result').map(d => d.kind === 'tool_result' && d.status), ['failed'])
})

/** 审批策略探针 ZA 场景（`zcode-za-session.log` 第 81 行 meta 的 `toolEvents`）：真实的读不存在文件那次调用的 tool.updated 序列。 */
function zaToolEvents(): ZcodeSessionEvent[] {
  const path = fileURLToPath(new URL('./fixtures/evidence/zcode-za-session.log', import.meta.url))
  const meta = readFileSync(path, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as { toolEvents?: Record<string, unknown>[] }).find(r => r.toolEvents?.some(e => e['kind'] === 'error'))
  assert.ok(meta?.toolEvents !== undefined, '证据日志里应有一次 tool.updated{kind:error}')
  const failed = meta.toolEvents.find(e => e['kind'] === 'error')!['toolCallId']
  return meta.toolEvents.filter(e => e['toolCallId'] === failed).map(({ type, ...payload }) => ({ type: String(type), payload }))
}

test('tool.updated{error} 真实帧回放（F008-CODE-013，ZA 场景读不存在的文件）：scheduled 省略入参 → 补取；error 帧在补取后结算为 failed，输出是 error 对象', () => {
  const mapper = new ZcodeEventMapper()
  const frames = zaToolEvents()
  assert.deepEqual(frames.map(f => (f.payload as { kind?: string } | undefined)?.kind), ['scheduled', 'started', 'error'])
  const mapped = frames.map(f => mapper.map(f))
  assert.ok(mapped[0]?.needsInput !== undefined, 'scheduled 省略了入参：先补取')
  const settled = [...(mapped[2]?.drafts ?? []), ...(mapped[2]?.afterInput ?? [])].find(d => d.kind === 'tool_result')
  assert.ok(settled?.kind === 'tool_result')
  assert.equal(settled.status, 'failed')
  assert.match(String((settled.output as { code?: unknown }).code), /TOOL_EXECUTION_FAILED/u)
})

test('结果只结算一次；重复的 result 进 raw', () => {
  const mapper = new ZcodeEventMapper()
  mapper.map({ type: 'tool.updated', payload: { kind: 'scheduled', toolCallId: 'c', toolName: 'Read', input: { file_path: '/a' } } })
  const first = mapper.map({ type: 'tool.updated', payload: { kind: 'result', toolCallId: 'c', result: { success: true } } })
  const again = mapper.map({ type: 'tool.updated', payload: { kind: 'result', toolCallId: 'c', result: { success: false } } })
  assert.equal(first.drafts.filter(d => d.kind === 'tool_result').length, 1)
  assert.deepEqual(again.drafts.map(d => d.kind), ['raw'])
})

test('入参省略且无缓存：不发空对象，要求会话补取；补取失败标注「入参未提供」', () => {
  const mapper = new ZcodeEventMapper()
  const m = mapper.map({ type: 'tool.updated', payload: { kind: 'scheduled', toolCallId: 'c9', toolName: 'Agent', inputOmitted: true, inputRef: 'model_stream', inputByteLength: 83 } })
  assert.deepEqual(m.drafts, [])
  assert.deepEqual(m.needsInput, { callId: 'c9', name: 'Agent' })
  const declared = mapper.declare('c9', 'Agent', undefined)
  assert.ok(declared.kind === 'tool_use')
  assert.deepEqual(declared.input, INPUT_UNAVAILABLE)
  // 补取成功时带完整入参，之后的 scheduled 重发不再声明第二次。
  const other = new ZcodeEventMapper()
  other.map({ type: 'tool.updated', payload: { kind: 'scheduled', toolCallId: 'c8', toolName: 'Agent', inputOmitted: true } })
  const ok = other.declare('c8', 'Agent', { prompt: 'x' })
  assert.ok(ok.kind === 'tool_use')
  assert.deepEqual(ok.input, { prompt: 'x' })
  assert.deepEqual(other.map({ type: 'tool.updated', payload: { kind: 'scheduled', toolCallId: 'c8', toolName: 'Agent' } }).drafts.map(d => d.kind), ['raw'])
})

test('补取：在 session/read 与 session/messages 两种回执里按 toolCallId 找到 state.input（门前探针 Q13 形状）', () => {
  const read = { parts: [{ messageId: 'm', callId: 'call_af89', state: { completedAt: 1, input: { description: 'd', prompt: 'p' } } }] }
  const messages = { messages: [{ parts: [{ type: 'text' }, { type: 'tool', callID: 'call_af89', tool: 'Agent', state: { status: 'completed', input: { description: 'd' } } }] }] }
  assert.deepEqual(findToolInput(read, 'call_af89'), { description: 'd', prompt: 'p' })
  assert.deepEqual(findToolInput(messages, 'call_af89'), { description: 'd' })
  assert.equal(findToolInput(read, 'call_other'), undefined)
})

test('隔离核验（gate-q2-control 对照组）：ReadSessionContext 的 tool_input_start 即判失效，先于工具执行', () => {
  const { mapped } = replay('gate-q2-control.log')
  const firstBreach = mapped.findIndex(m => m.breach !== undefined)
  const firstResult = mapped.findIndex(m => m.drafts.some(d => d.kind === 'tool_result'))
  assert.ok(firstBreach >= 0, '对照组日志里应判出隔离失效')
  assert.ok(firstBreach < firstResult, '核验须在工具结果之前')
  assert.match(mapped[firstBreach]?.breach ?? '', /ReadSessionContext/u)
  // 只有 tool_input_start / tool_call / tool.updated 三处会判；其它工具不判。
  const benign = replay('zcode-c-approval.log').mapped
  assert.equal(benign.some(m => m.breach !== undefined), false)
})

test('子 agent 的工具事件（source: subagent）照常映射为工具生命周期（gate-q11）', () => {
  const { drafts } = replay('gate-q11-subagent-approval.log')
  const uses = drafts.filter(d => d.kind === 'tool_use')
  const results = drafts.filter(d => d.kind === 'tool_result')
  assert.equal(uses.length, 3)
  assert.equal(results.length, 3)
})

test('turn.failed → 轮次结束信号（分类由会话按 failures 给出）；其余种类一律 raw 不丢信息', () => {
  const mapper = new ZcodeEventMapper()
  const failed = mapper.map({ type: 'turn.failed', payload: { error: { message: 'boom' }, turnPhase: 'model' } })
  assert.equal(failed.turnEnd, 'failed')
  assert.deepEqual(failed.drafts.map(d => d.kind), ['raw'])
  for (const type of ['checkpoint.created', 'message.upserted', 'turn.steerQueued', 'userInput.requested', 'permission.requested']) {
    const m = mapper.map({ type, payload: { a: 1 } })
    assert.deepEqual(m.drafts, [{ kind: 'raw', sourceType: type, payload: { a: 1 } }])
  }
})

test('审批种类按工具名', () => {
  assert.equal(approvalKindOf('Bash'), 'command_execution')
  assert.equal(approvalKindOf('Write'), 'file_write')
  assert.equal(approvalKindOf('WebFetch'), 'network')
  assert.equal(approvalKindOf('mcp__x__y'), 'other')
})

// ------------------------------------------------ FR-005 入参路径（F008 开发期结论：入参随 tool_use，补取失败才标注，晚到再补充）


const READ_WITH = (callId: string, input: unknown) => () => ({ projection: { mode: 'build' }, parts: [{ callId, state: { input } }] })

test('① scheduled 先于 tool_call、无缓存：按 toolCallId 从 session/read 补取成功 → tool_use 带完整入参', async () => {
  const h = harness()
  h.runner.onSpawn = proc => { proc.handlers.set('session/read', READ_WITH('c1', { command: 'npm test' })) }
  const { proc, session, seen } = await openReady(h, { prompt: 'x' })
  proc.event('tool.updated', { kind: 'scheduled', toolCallId: 'c1', toolName: 'Bash', inputOmitted: true, inputRef: 'model_stream' })
  await seen.waitFor(events => events.some(e => e.kind === 'tool_use'))
  const use = seen.events.find(e => e.kind === 'tool_use')
  assert.ok(use?.kind === 'tool_use')
  assert.deepEqual(use.input, { command: 'npm test' })
  assert.equal(proc.requests('session/read').length, 1)
  await session.dispose()
})

test('② 补取失败 → 标注「入参未提供」；之后 tool_call 晚到 → 发 tool_input 补充（先于结果）', async () => {
  const h = harness()
  h.runner.onSpawn = proc => { proc.handlers.set('session/read', () => ({ error: { code: -32000, message: 'gone' } })) }
  const { proc, session, seen } = await openReady(h, { prompt: 'x' })
  proc.event('tool.updated', { kind: 'scheduled', toolCallId: 'c2', toolName: 'Read', inputOmitted: true })
  await seen.waitFor(events => events.some(e => e.kind === 'tool_use'))
  const use = seen.events.find(e => e.kind === 'tool_use')
  assert.ok(use?.kind === 'tool_use' && isToolInputUnavailable(use.input))
  proc.event('model.streaming', { kind: 'tool_call', toolCallId: 'c2', toolName: 'Read', input: { file_path: '/repo/README.md' } })
  proc.event('tool.updated', { kind: 'result', toolCallId: 'c2', result: { success: true } })
  await seen.waitFor(events => events.some(e => e.kind === 'tool_result'))
  const kinds = seen.events.filter(e => e.kind === 'tool_use' || e.kind === 'tool_input' || e.kind === 'tool_result').map(e => e.kind)
  assert.deepEqual(kinds, ['tool_use', 'tool_input', 'tool_result'])
  assert.deepEqual((seen.events.find(e => e.kind === 'tool_input') as { input: unknown }).input, { file_path: '/repo/README.md' })
  await session.dispose()
})

test('③ 结果先于 scheduled、无缓存：先补取再声明（不直接标注），声明先于结果', async () => {
  const h = harness()
  h.runner.onSpawn = proc => { proc.handlers.set('session/read', READ_WITH('c3', { pattern: 'TODO' })) }
  const { proc, session, seen } = await openReady(h, { prompt: 'x' })
  proc.event('tool.updated', { kind: 'result', toolCallId: 'c3', toolName: 'Grep', result: { success: true } })
  await seen.waitFor(events => events.some(e => e.kind === 'tool_result'))
  const ordered = seen.events.filter(e => e.kind === 'tool_use' || e.kind === 'tool_result')
  assert.deepEqual(ordered.map(e => e.kind), ['tool_use', 'tool_result'])
  assert.deepEqual((ordered[0] as { input: unknown }).input, { pattern: 'TODO' })
  assert.equal(proc.requests('session/read').length, 1)
  await session.dispose()
})
