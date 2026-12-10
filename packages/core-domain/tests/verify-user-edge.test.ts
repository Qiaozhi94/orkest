/**
 * F016-CODE-020（design §5 推进机制 1：「插件卸载后实例停在执行节点，用户可直接派工继续」；§3 `to: 'user'`「用户自行决定下一步」）：
 * 执行结果交给用户（env_error / design_defect / evidence_incomplete，或要落推荐而落不了）与结果未定时，验证实例的下一节点 = 执行节点
 * （`parked`：只经显式归入，不自动归入、不作默认行为）——用户可再派一次执行继续；结果落到别的实例的推荐（impl_error 可落）时本实例不推进。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { BEHAVIOR_COMBO, comboStateOf, defaultBehaviorOf, pickComboDirect } from '../src/index.ts'
import type { Dispatch, EdgeOutcome, ExecutionRef, HandoffSuggestion, WorkMode } from '../src/index.ts'

const V = BEHAVIOR_COMBO.verify.version
const D = BEHAVIOR_COMBO.develop.version
const t = (min: number) => new Date(Date.UTC(2026, 9, 9, 8, min)).toISOString()

function dispatch(id: string, mode: WorkMode, min: number, node: string, over: Partial<Dispatch> = {}): Dispatch {
  return {
    dispatch_id: id, room_id: 'r', task_id: 'task', origin: 'user', target_participant_id: `par-${id}`, combo_snapshot: { combo_ref: 'claude-code/x' },
    instruction: 'i', context_sources: [], adoption: 'pending', state: 'settled', idempotency_key: id, created_at: t(min), submitted_at: t(min + 1), settled_at: t(min + 2), mode,
    behavior_combo_instance_id: 'bci:v0', behavior_node_id: node, behavior_combo_def_version: V, track: 'test', behavior_bound_instance_id: 'bci:dev', ...over,
  }
}
const exec = (d: string): ExecutionRef => ({
  execution_id: `exe-${d}`, dispatch_id: d, sequence: 1, executor_id: 'claude-code', runtime_id: 'local', executor_session_id: `ses-${d}`, observed_state: 'completed',
  cold_start: true, last_observed_at: t(0), host_tools_available: ['handoff'],
})
const done = (d: string): HandoffSuggestion => ({
  id: `hs-${d}`, dispatch_id: d, execution_id: `exe-${d}`, call_seq: 1, args: { action: 'done', reason: 'ok' }, verdict: 'accepted', reasons: [], observed_via: 'callback', created_at: t(30),
})
// 开发实例（绑定对象）：实现已结算，下一节点检视。
const dev = dispatch('d1', 'implement', 0, 'implement', { behavior_combo_instance_id: 'bci:dev', behavior_combo_def_version: D, track: undefined, behavior_bound_instance_id: undefined })
function chain(o?: EdgeOutcome): Dispatch[] {
  return [
    dev, dispatch('v0', 'implement', 2, 'design'), dispatch('v1', 'implement', 4, 'impl'), dispatch('v2', 'verify', 6, 'review'),
    dispatch('v3', 'execute', 9, 'execute', o === undefined ? {} : { node_outcome: { outcome: o, source: 'evidence_check', check_ref: 'check:x', recorded_at: t(20) } }),
  ]
}
const stateOf = (ds: Dispatch[]) => comboStateOf({ dispatches: ds, executions: ds.map(d => exec(d.dispatch_id)), handoffSuggestions: ds.map(d => done(d.dispatch_id)) })
const verifyOf = (ds: Dispatch[]) => stateOf(ds).find(i => i.id === 'bci:v0')

test('交给用户 / 结果未定：验证实例的下一节点 = 执行（parked），实例进行中', () => {
  for (const o of ['env_error', 'design_defect', 'evidence_incomplete', undefined] as const) {
    const i = verifyOf(chain(o))
    assert.deepEqual([i?.ended, i?.currentNode, i?.next], [false, 'execute', { nodeId: 'execute', behavior: 'execute', parked: true }], String(o))
  }
  const unresolvable = chain('impl_error').filter(d => d.dispatch_id !== 'd1')
  assert.deepEqual(verifyOf(unresolvable)?.next, { nodeId: 'execute', behavior: 'execute', parked: true }, '实现错而落不了推荐：同样交给用户')
  // recordOutcome 已落的推荐（proposed，父派工 = 执行派工；F016-CODE-074：推荐记录不在 = 落不了，同样交给用户）。
  const landed = dispatch('rec', 'implement', 30, 'implement', { origin: 'system_recommended', parent_dispatch_id: 'v3', state: 'proposed', behavior_combo_instance_id: 'bci:dev', behavior_combo_def_version: D })
  assert.equal(verifyOf([...chain('impl_error'), landed])?.next, undefined, '实现错、推荐落在开发实例：本实例不推进')
  assert.deepEqual(verifyOf(chain('impl_error'))?.next, { nodeId: 'execute', behavior: 'execute', parked: true }, '实现错、推荐应落而记录不在（propose 被拒）：交给用户')
  assert.equal(verifyOf(chain('pass'))?.ended, true)
})

test('用户直接派「执行」：须显式归入该验证实例（不自动归入），归入后落在执行节点、测试轨、绑定沿用', () => {
  const instances = stateOf(chain('env_error'))
  const auto = pickComboDirect(instances, { dispatchId: 'x2', behavior: 'execute', targetParticipantId: 'par-x2' })
  assert.equal(auto.kind, 'needs_pick')
  const picked = pickComboDirect(instances, { dispatchId: 'x2', behavior: 'execute', targetParticipantId: 'par-x2', comboInstanceId: 'bci:v0' })
  assert.deepEqual(picked, { kind: 'assign', assignment: { behavior_combo_instance_id: 'bci:v0', behavior_node_id: 'execute', behavior_combo_def_version: V, track: 'test', behavior_bound_instance_id: 'bci:dev' } })
})

test('parked 的下一节点不作默认行为：验证实例最近活动时默认仍是实现（不因实例一直进行中改成「执行」）', () => {
  for (const o of ['env_error', 'design_defect', 'evidence_incomplete', undefined] as const) assert.equal(defaultBehaviorOf(stateOf(chain(o))), 'implement', String(o))
})
