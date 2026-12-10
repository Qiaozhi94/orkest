/**
 * F040 T028 / FR-011 / AC-015 —— Core 侧的文本交接通道：
 * - 交付取通道：新建取该组合所属执行器运行时信息的 `hostToolChannel`（组合事实）、续用取 `hostToolsOf`、取不到继承创建会话的执行；
 *   intent 与 ExecutionRef 记 `host_tools_channel`，提示行按通道换成「回答末尾输出交接块」并带 handoff 入参 schema；
 * - 执行绑定收到带 `channel` 的可用性事件即改写；
 * - 文本来源的调用（`observed` + `source: text_block`）落建议时记 `observed_source`，推荐停在 proposed——**没有自动确认路径**，
 *   直到用户确认才派出（结论依据见 design §4「没有自动确认路径」）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { hostToolsAvailabilityEvent } from '@qiaozhi/orkest-contracts'
import { executionIdOf } from '@qiaozhi/orkest-core-domain'

import { HANDOFF_TOOL } from '../src/handoff-intake.ts'
import type { ComboFact } from '../src/logic.ts'
import { CLAUDE, CODEX, DEFAULT_FACTS, at, dispatchHarness } from './support/dispatch-harness.ts'
import { answered, delivered, executionOf, promptOf, reload } from './support/mode-harness.ts'

const TOOL_HINT = '完成本次派工时，请调用一次 handoff 工具'
const TEXT_HINT = '完成本次派工时，请在回答的最后输出一个交接块'
const TEXT_FACTS: readonly ComboFact[] = DEFAULT_FACTS.map(f => f.comboRef === CODEX.comboRef ? { ...f, hostToolChannel: 'text_block' as const } : f)
const harness = () => dispatchHarness({ f005: { facts: () => TEXT_FACTS } })
const expectedOf = (h: Awaited<ReturnType<typeof harness>>, dispatchId: string) => h.executors.calls.start.find(c => c.executionId === executionIdOf(dispatchId))?.expectedHostToolChannel

test('F040 T028：新建会话按组合事实取通道——文本通道的执行记 host_tools_channel、提示行换成交接块并带 schema；工具通道不变', async () => {
  const h = await harness()
  try {
    const text = await delivered(h, 'm-1', 'implement')
    assert.equal(executionOf(h, text.dispatch_id)?.host_tools_channel, 'text_block')
    const op = h.f.store.list('operations').find(o => o.dispatch_id === text.dispatch_id && o.intent !== undefined)
    assert.equal((op?.intent as { host_tools_requested?: { channel?: string } } | undefined)?.host_tools_requested?.channel, 'text_block', '先进 intent（#12 同类）')
    const prompt = promptOf(h, text.dispatch_id)
    assert.ok(prompt.includes(TEXT_HINT) && !prompt.includes(TOOL_HINT))
    assert.ok(prompt.includes(JSON.stringify(HANDOFF_TOOL.inputSchema)), '交接块 schema 与 handoff 工具同一份')
    const tool = await delivered(h, 'm-2', 'discuss', [CLAUDE.comboRef])
    assert.equal(executionOf(h, tool.dispatch_id)?.host_tools_channel, undefined)
    assert.ok(promptOf(h, tool.dispatch_id).includes(TOOL_HINT))
  } finally { await h.f.close() }
})

test('F040 T028：续用同一会话——hostToolsOf 没值时继承创建会话的执行；有值时以它的 channel 为准', async () => {
  const h = await harness()
  try {
    const first = await answered(h, 'm-1', 'implement', '好了。')
    const session = executionOf(h, first.dispatch_id)!.executor_session_id
    const inherited = await answered(h, 'm-2', 'implement', '又好了。')
    assert.equal(executionOf(h, inherited.dispatch_id)?.executor_session_id, session)
    assert.equal(executionOf(h, inherited.dispatch_id)?.host_tools_channel, 'text_block')
    assert.ok(promptOf(h, inherited.dispatch_id).includes(TEXT_HINT))
    h.executors.hostTools.set(session, { available: ['handoff'] })
    const live = await delivered(h, 'm-3', 'implement')
    assert.equal(executionOf(h, live.dispatch_id)?.host_tools_channel, undefined, '存活进程报的是工具通道')
    assert.ok(promptOf(h, live.dispatch_id).includes(TOOL_HINT))
  } finally { await h.f.close() }
})

test('F040 T028：执行绑定收到带 channel 的可用性事件 → 改写 host_tools_channel；不带即清掉', async () => {
  const h = await harness()
  try {
    const d = await delivered(h, 'm-1', 'discuss', [CLAUDE.comboRef])
    const exec = executionOf(h, d.dispatch_id)!
    await h.emit(exec.executor_session_id, { ...hostToolsAvailabilityEvent({ available: ['handoff'], channel: 'text_block' }), ...at() })
    assert.equal(executionOf(h, d.dispatch_id)?.host_tools_channel, 'text_block')
    await h.emit(exec.executor_session_id, { ...hostToolsAvailabilityEvent({ available: ['handoff'] }), ...at() })
    assert.equal(executionOf(h, d.dispatch_id)?.host_tools_channel, undefined)
  } finally { await h.f.close() }
})

test('F040 T028：文本来源的建议记 observed_source，推荐停在 proposed，不自动派出（直到用户确认）', async () => {
  const h = await harness()
  try {
    const d = await delivered(h, 'm-1', 'discuss')
    const exe = executionIdOf(d.dispatch_id)
    const verdict = await h.executors.hostToolRegistration!.onCall({ executionId: exe, toolName: 'handoff', callSeq: 1, args: { action: 'next_member', instruction: '验证一下', combo_ref: CLAUDE.comboRef, mode: 'verify', reason: '换个组合验证' }, via: 'observed', source: 'text_block' })
    assert.equal(verdict.ok, true)
    const exec = executionOf(h, d.dispatch_id)!
    h.executors.writeTurn(exec.executor_session_id, exe, 'completed', '好了。')
    await h.emit(exec.executor_session_id, { kind: 'turn_completed', ...at() })
    await h.dispatch.idle()
    const suggestion = h.f.store.list('handoff_suggestions')[0]!
    assert.deepEqual([suggestion.observed_via, suggestion.observed_source, suggestion.verdict], ['observed', 'text_block', 'accepted'])
    const recs = h.f.store.list('dispatches').filter(x => x.parent_dispatch_id === d.dispatch_id)
    assert.deepEqual(recs.map(r => r.state), ['proposed'])
    const starts = h.executors.calls.start.length + h.executors.calls.continue.length
    await h.elapse()
    await h.dispatch.idle()
    assert.equal(reload(h, recs[0]!.dispatch_id).state, 'proposed', '时间流逝也不自动确认')
    assert.equal(h.executors.calls.start.length + h.executors.calls.continue.length, starts, '没有派出新执行')
  } finally { await h.f.close() }
})

test('F040 T031（B）：start 请求带交付选定的通道作期望值——文本通道 text_block、工具通道 tool', async () => {
  const h = await harness()
  try {
    const text = await delivered(h, 'm-1', 'implement')
    assert.equal(expectedOf(h, text.dispatch_id), 'text_block')
    const tool = await delivered(h, 'm-2', 'discuss', [CLAUDE.comboRef])
    assert.equal(expectedOf(h, tool.dispatch_id), 'tool')
  } finally { await h.f.close() }
})

test('F040 T031（B）：start 被拒 incompatible_version → 重探组合事实；同一组合下一次 start 按新通道给提示与期望值', async () => {
  let facts = TEXT_FACTS
  let reprobes = 0
  const h = await dispatchHarness({ f005: { facts: () => facts, reprobe: async () => { reprobes += 1; facts = DEFAULT_FACTS } } })
  try {
    h.executors.rejectWith('start', 'incompatible_version', '宿主工具通道已变化（交付按 text_block 给了提示，OpenCode 1.18.35 是 tool），已重新识别，请重新派工')
    const first = await delivered(h, 'm-1', 'implement')
    await h.dispatch.idle()
    assert.equal(reload(h, first.dispatch_id).failure_code, 'incompatible_version')
    assert.equal(reprobes, 1, '收到 incompatible_version 即重探')
    const second = await delivered(h, 'm-2', 'implement')
    assert.equal(expectedOf(h, second.dispatch_id), 'tool')
    assert.ok(promptOf(h, second.dispatch_id).includes(TOOL_HINT))
  } finally { await h.f.close() }
})

test('F040-CODE-006：执行绑定收到适配器的交接块结论 → 原样记到 ExecutionRef（rejected 带原因）；形状不对的不记', async () => {
  const { handoffBlockVerdictEvent, HANDOFF_BLOCK_VERDICT_SOURCE } = await import('@qiaozhi/orkest-contracts')
  const h = await harness()
  try {
    const d = await delivered(h, 'm-1', 'implement')
    const session = executionOf(h, d.dispatch_id)!.executor_session_id
    await h.emit(session, { kind: 'raw', sourceType: HANDOFF_BLOCK_VERDICT_SOURCE, payload: { verdict: 'maybe' }, ...at() })
    assert.equal(executionOf(h, d.dispatch_id)?.handoff_block_verdict, undefined)
    await h.emit(session, { ...handoffBlockVerdictEvent({ verdict: 'rejected', reason: '交接块不在回答末尾（块后还有正文）' }), ...at() })
    assert.deepEqual([executionOf(h, d.dispatch_id)?.handoff_block_verdict, executionOf(h, d.dispatch_id)?.handoff_block_reason], ['rejected', '交接块不在回答末尾（块后还有正文）'])
    await h.emit(session, { ...handoffBlockVerdictEvent({ verdict: 'accepted' }), ...at() })
    assert.deepEqual([executionOf(h, d.dispatch_id)?.handoff_block_verdict, executionOf(h, d.dispatch_id)?.handoff_block_reason], ['accepted', undefined])
  } finally { await h.f.close() }
})
