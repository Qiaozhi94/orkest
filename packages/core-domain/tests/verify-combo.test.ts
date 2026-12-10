/**
 * F016 T013（`FR-010`, `DR-003`, `AC-012`；design §5「验证」组合定义表）。
 *
 * 内置「验证」= 验证设计 → 验证实现 → 验证检视 → 执行；全部节点在测试轨，轨道是**节点**属性、派工时冻结（不是行为原语）。
 * 「验证」实例只能经插件的能力推荐启动（`startVerifyInstance`），`comboEntryFor` 不把任何行为映射到它；实例首派记绑定的开发实例，
 * 后续节点沿出边继承。归属字段与轨道都在 `ComboAssignment` 里，随派工的 intent 一起落盘（静默失效 #12 / #23）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { WORK_MODES } from '@qiaozhi/orkest-contracts'

import { BEHAVIOR_COMBO, assignComboViaEdge, comboDefOfVersion, comboEntryFor, comboStateOf, startVerifyInstance } from '../src/index.ts'
import type { ComboEdge, ComboStateInput, Dispatch, ExecutionRef, HandoffSuggestion, WorkMode } from '../src/index.ts'

const VERIFY = BEHAVIOR_COMBO.verify
const t = (min: number) => new Date(Date.UTC(2026, 9, 9, 8, min)).toISOString()

test('「验证」定义：节点、轨道、追加必需来源、出边与系统标记（design §5 表）', () => {
  assert.equal(VERIFY.version, 'builtin:verify@1')
  assert.deepEqual(VERIFY.nodes, [
    { id: 'design', behavior: 'implement', track: 'test', label: '验证设计' },
    { id: 'impl', behavior: 'implement', track: 'test', requiredRoles: ['plan'], label: '验证实现' },
    { id: 'review', behavior: 'verify', track: 'test' },
    { id: 'execute', behavior: 'execute', track: 'test' },
  ])
  assert.deepEqual(VERIFY.entries, ['design'])
  const row = (e: ComboEdge) => [e.from, e.outcome, typeof e.to === 'string' ? e.to : JSON.stringify(e.to), e.target, e.system === true]
  assert.deepEqual(VERIFY.edges.map(row), [
    ['design', 'handoff', 'impl', 'same_author_or_suggested', false],
    ['impl', 'handoff', 'review', 'fresh', false],
    ['review', 'pass', 'execute', 'fresh', true],
    ['review', 'fail', 'impl', 'same_author_or_suggested', false],
    ['execute', 'pass', 'end', 'suggested', true],
    ['execute', 'impl_error', '{"bound":"implement"}', 'same_author_or_suggested', true],
    ['execute', 'test_error', 'impl', 'same_author_or_suggested', true],
    ['execute', 'env_error', 'user', 'suggested', true],
    ['execute', 'design_defect', 'user', 'suggested', true],
    ['execute', 'evidence_incomplete', 'user', 'suggested', true],
  ])
  assert.equal(comboDefOfVersion('builtin:verify@1'), VERIFY)
})

test('「验证」不从直接派工开实例：comboEntryFor 对任何行为都不映射到它', () => {
  for (const m of WORK_MODES) assert.notEqual(comboEntryFor(m)?.def.id, 'verify', m)
})

test('startVerifyInstance：首派落在 design、测试轨、记绑定的开发实例；实例 id 确定性派生（#8）', () => {
  assert.deepEqual(startVerifyInstance('dsp_v1', 'bci:dsp_dev'), {
    behavior_combo_instance_id: 'bci:dsp_v1', behavior_node_id: 'design', behavior_combo_def_version: 'builtin:verify@1',
    track: 'test', behavior_bound_instance_id: 'bci:dsp_dev',
  })
  assert.deepEqual(startVerifyInstance('dsp_v2'), {
    behavior_combo_instance_id: 'bci:dsp_v2', behavior_node_id: 'design', behavior_combo_def_version: 'builtin:verify@1', track: 'test',
  }, '没有开发实例时不带绑定（实现错交给用户）')
})

function dispatch(id: string, mode: WorkMode, min: number, node: string, over: Partial<Dispatch> = {}): Dispatch {
  return {
    dispatch_id: id, room_id: 'r', task_id: 'task', origin: 'user', target_participant_id: `par-${id}`, combo_snapshot: { combo_ref: 'claude-code/x' },
    instruction: 'i', context_sources: [], adoption: 'pending', state: 'settled', idempotency_key: id, created_at: t(min), submitted_at: t(min + 1),
    settled_at: t(min + 2), mode, behavior_combo_instance_id: 'bci:v0', behavior_node_id: node, behavior_combo_def_version: VERIFY.version,
    track: 'test', behavior_bound_instance_id: 'bci:dev', ...over,
  }
}
const exec = (d: string): ExecutionRef => ({
  execution_id: `exe-${d}`, dispatch_id: d, sequence: 1, executor_id: 'claude-code', runtime_id: 'local', executor_session_id: `ses-${d}`, observed_state: 'completed',
  cold_start: true, last_observed_at: t(0), host_tools_available: ['handoff'],
})
const done = (d: string): HandoffSuggestion => ({
  id: `hs-${d}`, dispatch_id: d, execution_id: `exe-${d}`, call_seq: 1, args: { action: 'done', reason: 'ok' }, verdict: 'accepted', reasons: [], observed_via: 'callback', created_at: t(30),
})

test('沿出边归属继承轨道与绑定：design → impl、impl → review', () => {
  const design = dispatch('v0', 'implement', 0, 'design')
  assert.deepEqual(assignComboViaEdge(design, { dispatchId: 'v1', behavior: 'implement' }), {
    behavior_combo_instance_id: 'bci:v0', behavior_node_id: 'impl', behavior_combo_def_version: VERIFY.version, track: 'test', behavior_bound_instance_id: 'bci:dev',
  })
  const impl = dispatch('v1', 'implement', 3, 'impl')
  assert.deepEqual(assignComboViaEdge(impl, { dispatchId: 'v2', behavior: 'verify' }), {
    behavior_combo_instance_id: 'bci:v0', behavior_node_id: 'review', behavior_combo_def_version: VERIFY.version, track: 'test', behavior_bound_instance_id: 'bci:dev',
  })
})

test('实例派生：检视通过 → 下一节点为执行；执行没有结果时停在执行节点、未结束', () => {
  const ds = [dispatch('v0', 'implement', 0, 'design'), dispatch('v1', 'implement', 3, 'impl'), dispatch('v2', 'verify', 6, 'review')]
  const input: ComboStateInput = { dispatches: ds, executions: ds.map(d => exec(d.dispatch_id)), handoffSuggestions: [done('v2')] }
  const [inst] = comboStateOf(input)
  assert.equal(inst?.currentNode, 'review')
  assert.deepEqual(inst?.next, { nodeId: 'execute', behavior: 'execute' })
  const withExec = [...ds, dispatch('v3', 'execute', 9, 'execute')]
  const [after] = comboStateOf({ dispatches: withExec, executions: withExec.map(d => exec(d.dispatch_id)), handoffSuggestions: [done('v2'), done('v3')] })
  assert.equal(after?.currentNode, 'execute')
  assert.equal(after?.ended, false, '执行成员的 done 不是执行结论；结论只来自 node_outcome（T016）')
  assert.deepEqual(after?.next, { nodeId: 'execute', behavior: 'execute', parked: true }, 'F016-CODE-020：结果未定时用户可显式归入再派执行')
})

// ---------------------------------------------------------------- T043：系统出边的合并投影

test('T043：节点上的系统出边合并投影为一条不带行为的出边——检视 pass、执行 done；非系统边照旧；开发组合不变', async () => {
  const { nextEdgesOf, edgePolicyOf, edgeText } = await import('../src/index.ts')
  const v = BEHAVIOR_COMBO.verify.version
  assert.deepEqual(nextEdgesOf(v, 'review'), [{ outcome: 'pass', system: true }, { outcome: 'fail', mode: 'implement' }])
  assert.deepEqual(nextEdgesOf(v, 'execute'), [{ outcome: 'done', system: true }])
  assert.deepEqual(edgePolicyOf(nextEdgesOf(v, 'review') ?? []), { done: true, behaviors: ['implement'] })
  assert.deepEqual(edgePolicyOf(nextEdgesOf(v, 'execute') ?? []), { done: true, behaviors: [] })
  assert.equal(edgeText({ outcome: 'pass', system: true }), '通过：action=done')
  assert.equal(edgeText({ outcome: 'done', system: true }), '结束：action=done，并给出 evidence.failure_class')
  assert.deepEqual(nextEdgesOf(BEHAVIOR_COMBO.develop.version, 'verify'), [{ outcome: 'pass' }, { outcome: 'fail', mode: 'implement' }])
})

test('T043：检视成员的 done 被收下；执行成员的 next_member 被 edge_not_allowed 拒绝', async () => {
  const { nextEdgesOf, validateSuggestion } = await import('../src/index.ts')
  const v = BEHAVIOR_COMBO.verify.version
  const ref = 'claude-code/cli-login/haiku/high'
  const facts = (node: string) => ({ combos: [{ comboRef: ref, available: true, rateLimits: false }], tiers: new Map(), suggesterComboRef: ref, nextEdges: nextEdgesOf(v, node) })
  assert.equal(validateSuggestion({ action: 'done', reason: '通过' }, facts('review')).ok, true)
  const r = validateSuggestion({ action: 'next_member', combo_ref: ref, mode: 'implement', reason: 'r', instruction: 'i' }, facts('execute'))
  assert.ok(!r.ok && r.reasons.some(x => x.code === 'edge_not_allowed'))
  assert.equal(validateSuggestion({ action: 'done', reason: '跑完了' }, facts('execute')).ok, true)
})
