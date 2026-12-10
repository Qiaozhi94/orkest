/**
 * F016 T015（`FR-009`, `AC-011`；design §5「命令清单装配」、§3 行为档案「执行」）。
 *
 * - 「执行」冷启动：新编号成员、新会话；只给任务目标、命令清单与指令——不给实现过程与检视对话。
 * - 命令清单 = 同一验证实例内最后一条带 `commands` 的建议（design / impl 节点），作为必需来源 `command_plan` 渲染（逐条、不改写）；
 *   它的引用随 `context_refs` 先入 intent（#12）；没有清单 → `missing_source`，不交付（#6）。
 * - 「验证实现」节点追加必需来源 `plan`（同实例「验证设计」的回答）；缺项判定由 core-domain `context-assembly` 的用例锁住。
 * - 执行节点只投影 `done`：执行成员的 `next_member` 被 `edge_not_allowed` 拒绝（T043 已落，这里在交付后的受理上复核）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { BEHAVIOR_COMBO, defaultMemberIdOf, executionIdOf, handoffSuggestionIdOf } from '@qiaozhi/orkest-core-domain'
import type { Dispatch } from '@qiaozhi/orkest-core-domain'

import { ProjectionService } from '../src/logic.ts'
import { CLAUDE, CODEX, DEFAULT_FACTS, dispatchHarness } from './support/dispatch-harness.ts'
import { promptOf } from './support/mode-harness.ts'

type H = Awaited<ReturnType<typeof dispatchHarness>>
const VER = BEHAVIOR_COMBO.verify.version
const later = (iso: string, s: number) => new Date(Date.parse(iso) + s * 1000).toISOString()

/** 夹具：验证实例里的一条已结算派工（带可读的回答与可选的 handoff 建议）。 */
async function settledAt(h: H, base: Dispatch, id: string, node: string, mode: Dispatch['mode'], s: number, opts: { answer?: string; suggestion?: Record<string, unknown> } = {}) {
  const { source_message_id: _src, ...rest } = base
  const d: Dispatch = {
    ...rest, dispatch_id: id, idempotency_key: id, state: 'settled', settled_at: later(base.created_at, s), submitted_at: later(base.created_at, s - 1), mode,
    behavior_combo_instance_id: 'bci:dsp_design', behavior_node_id: node, behavior_combo_def_version: VER, track: 'test',
  }
  await h.f.store.put('dispatches', d)
  const exe = executionIdOf(id)
  await h.f.store.put('executions', { execution_id: exe, dispatch_id: id, sequence: 1, executor_id: 'codex', runtime_id: 'local', executor_session_id: `ses-${id}`, observed_state: 'completed', cold_start: true, last_observed_at: d.settled_at as string, host_tools_available: ['handoff'] })
  h.executors.writeTurn(`ses-${id}`, exe, 'completed', opts.answer ?? `${id} 的回答`)
  if (opts.suggestion !== undefined) {
    await h.f.store.put('handoff_suggestions', {
      id: handoffSuggestionIdOf(exe, 1), dispatch_id: id, execution_id: exe, call_seq: 1, args: opts.suggestion, verdict: 'accepted', reasons: [], observed_via: 'callback',
      created_at: d.settled_at as string, ...(opts.suggestion.evidence === undefined ? {} : { evidence: { accepted: opts.suggestion.evidence as never, rejected: [] } }),
    })
  }
  return d
}

async function verifyInstance(withCommands: boolean) {
  const h = await dispatchHarness({ f005: { facts: () => DEFAULT_FACTS } })
  const ids = await h.dispatched()
  const real = h.f.store.get('dispatches', ids.dispatchId)!
  await h.f.store.put('dispatches', { ...real, state: 'settled', settled_at: real.created_at })
  const commands = { commands: [{ command: 'npm test', purpose: '单元测试' }, { command: 'npm run lint' }] }
  await settledAt(h, real, 'dsp_design', 'design', 'implement', 10, { answer: '设计：先跑单元测试再跑 lint', suggestion: { action: 'next_member', mode: 'implement', reason: 'r', ...(withCommands ? { evidence: commands } : {}) } })
  await settledAt(h, real, 'dsp_impl', 'impl', 'implement', 20, { answer: '实现过程：改了 test/a.test.ts', suggestion: { action: 'next_member', mode: 'verify', reason: 'r' } })
  await settledAt(h, real, 'dsp_review', 'review', 'verify', 30, { answer: '检视对话：通过', suggestion: { action: 'done', reason: '通过' } })
  return { h, real }
}

const sendExecute = (h: H, id: string) => h.dispatch.send({ roomId: h.room.room_id, clientMessageId: id, body: '按命令清单执行', mentions: [{ comboRef: CLAUDE.comboRef }], mode: 'execute', comboInstanceId: 'bci:dsp_design' })

test('执行：冷启动编号成员、只给目标 / 命令清单 / 指令，命令逐条原样；context_refs 记清单引用', async () => {
  const { h } = await verifyInstance(true)
  try {
    const r = await sendExecute(h, 'm-exe')
    assert.ok(r.ok, JSON.stringify(r))
    await h.elapse()
    const d = h.f.store.get('dispatches', r.dispatches[0]!.dispatch_id)!
    assert.equal(d.state, 'submitted', d.failure_code)
    // 直接派工的编号成员按本条消息派生（推荐派工才按派工派生）：只断言不是默认成员。
    assert.notEqual(d.target_participant_id, defaultMemberIdOf(h.room.room_id, CLAUDE.comboRef), '冷启动：新编号成员')
    assert.equal(h.executors.calls.start.some(c => c.executionId === executionIdOf(d.dispatch_id)), true, '新会话')
    const prompt = promptOf(h, d.dispatch_id)
    assert.match(prompt, /命令清单[^\n]*\n1\. npm test（单元测试）\n2\. npm run lint/u)
    for (const hidden of ['实现过程', '检视对话', '设计：先跑']) assert.equal(prompt.includes(hidden), false, hidden)
    assert.deepEqual(d.context_refs?.filter(x => x.role === 'command_plan').map(x => [x.kind, x.id]), [['command_plan', handoffSuggestionIdOf(executionIdOf('dsp_design'), 1)]])
    // 能力读视图给出冻结的清单（插件命令核对按它比对）。
    const view = new ProjectionService({ store: h.f.store, readSessionEvents: async () => [] }).capabilityDispatchView(d.dispatch_id)
    assert.deepEqual(view?.commandPlan, [{ command: 'npm test', purpose: '单元测试' }, { command: 'npm run lint' }])
  } finally { await h.f.close() }
})

test('执行：同一实例里没有带 commands 的建议 → missing_source，不交付', async () => {
  const { h } = await verifyInstance(false)
  try {
    const r = await sendExecute(h, 'm-exe')
    assert.ok(r.ok)
    await h.elapse()
    const d = h.f.store.get('dispatches', r.dispatches[0]!.dispatch_id)!
    assert.deepEqual([d.state, d.failure_code], ['failed', 'missing_source'])
    assert.equal(h.executors.calls.start.some(c => c.executionId === executionIdOf(d.dispatch_id)), false)
  } finally { await h.f.close() }
})

test('验证实现：追加必需来源「计划」= 同实例验证设计的回答', async () => {
  const h = await dispatchHarness({ f005: { facts: () => DEFAULT_FACTS } })
  try {
    const ids = await h.dispatched()
    const real = h.f.store.get('dispatches', ids.dispatchId)!
    // 夹具里那条派工改为讨论：同一成员续用它的会话不算看到实现轨（T014 轨道检查）。
    await h.f.store.put('dispatches', { ...real, mode: 'discuss', state: 'settled', settled_at: real.created_at })
    await settledAt(h, real, 'dsp_design', 'design', 'implement', 10, { answer: '设计：断言锁定次数', suggestion: { action: 'next_member', mode: 'implement', reason: 'r' } })
    const r = await h.dispatch.send({ roomId: h.room.room_id, clientMessageId: 'm-impl', body: '按设计写测试', mentions: [{ comboRef: CODEX.comboRef }], mode: 'implement', comboInstanceId: 'bci:dsp_design' })
    assert.ok(r.ok, JSON.stringify(r))
    await h.elapse()
    const d = h.f.store.get('dispatches', r.dispatches[0]!.dispatch_id)!
    assert.equal(d.behavior_node_id, 'impl')
    assert.match(promptOf(h, d.dispatch_id), /计划[^\n]*\n设计：断言锁定次数/u)
  } finally { await h.f.close() }
})
