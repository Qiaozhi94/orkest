/**
 * F016-CODE-019 — 执行结果的出边要落推荐而**落不了**（绑定实例 / 本实例在目标节点没有原作者）时，与 `recordOutcome` 同一判定
 * （`outcomeLandingOf`）派生 `verify_needs_user`，不静默：既没有推荐也没有提醒，实例就卡在执行节点无人知道。
 * F016-CODE-072：原作者不取失败的派工。F016-CODE-074：推荐应落而记录不在（propose 被拒）同样交给用户（`outcomeNeedsUser`）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { BEHAVIOR_COMBO, attentionItems, comboStateOf, outcomeLandingOf, outcomeNeedsUser } from '../src/index.ts'
import type { CoreSnapshot, Dispatch, EdgeOutcome, ExecutionRef, HandoffSuggestion } from '../src/index.ts'

const V = BEHAVIOR_COMBO.verify.version
const D = BEHAVIOR_COMBO.develop.version
const t = (min: number) => new Date(Date.UTC(2026, 9, 9, 8, min)).toISOString()
const NOW = Date.UTC(2026, 9, 9, 10, 0)

function dispatch(id: string, min: number, over: Partial<Dispatch>): Dispatch {
  return {
    dispatch_id: id, room_id: 'r', task_id: 'task', origin: 'user', target_participant_id: `par-${id}`, combo_snapshot: { combo_ref: 'claude-code/x' },
    instruction: 'i', context_sources: [], adoption: 'pending', state: 'settled', idempotency_key: id, created_at: t(min), submitted_at: t(min + 1), settled_at: t(min + 2), ...over,
  }
}
const inV = (node: string) => ({ behavior_combo_instance_id: 'bci:v0', behavior_node_id: node, behavior_combo_def_version: V, track: 'test' as const, behavior_bound_instance_id: 'bci:dev' })
const execute = (o: EdgeOutcome) => dispatch('v3', 9, { mode: 'execute', ...inV('execute'), node_outcome: { outcome: o, source: 'evidence_check', check_ref: 'check:x', recorded_at: t(20) } })
const exec = (d: string): ExecutionRef => ({
  execution_id: `exe-${d}`, dispatch_id: d, sequence: 1, executor_id: 'claude-code', runtime_id: 'local', executor_session_id: `ses-${d}`, observed_state: 'completed',
  cold_start: true, last_observed_at: t(0), host_tools_available: ['handoff'],
})
const done = (d: string): HandoffSuggestion => ({
  id: `hs-${d}`, dispatch_id: d, execution_id: `exe-${d}`, call_seq: 1, args: { action: 'done', reason: 'ok' }, verdict: 'accepted', reasons: [], observed_via: 'callback', created_at: t(30),
})
function snapshot(ds: Dispatch[]): CoreSnapshot {
  return {
    tasks: [{ task_id: 'task', goal: 'g', lifecycle: 'open', created_at: t(0), updated_at: t(0) } as never],
    rooms: [{ room_id: 'r', task_id: 'task', title: 'r', state: 'active', created_at: t(0) } as never],
    participants: [], messages: [], dispatches: ds, executions: ds.map(d => exec(d.dispatch_id)), operations: [], handoffSuggestions: ds.map(d => done(d.dispatch_id)),
  }
}
const codesFor = (ds: Dispatch[]) => attentionItems(snapshot(ds), NOW).filter(i => i.ref.id === 'v3').map(i => i.code)

test('impl_error：有绑定实例但其「实现」节点没有派工 → 落不了推荐 → verify_needs_user', () => {
  const ds = [dispatch('v1', 3, { mode: 'implement', ...inV('impl') }), execute('impl_error')]
  assert.equal(outcomeLandingOf(ds[1]!, ds).kind, 'user')
  assert.deepEqual(codesFor(ds), ['verify_needs_user'])
})

test('test_error：本实例「验证实现」没有原作者（只有撤销的派工）→ verify_needs_user', () => {
  const ds = [dispatch('v1', 3, { mode: 'implement', ...inV('impl'), state: 'cancelled' }), execute('test_error')]
  assert.deepEqual(codesFor(ds), ['verify_needs_user'])
})

/** recordOutcome 落下的系统推荐（proposed，父派工 = 执行派工）。 */
const outcomeRec = (state: Dispatch['state'] = 'proposed') => dispatch('rec', 30, { mode: 'implement', origin: 'system_recommended', parent_dispatch_id: 'v3', state })

test('能落推荐（绑定实例「实现」节点有原作者）→ 判定为 recommend，目标即原作者；推荐已落 → 不出交给用户的提醒', () => {
  const dev = dispatch('d1', 1, { mode: 'implement', behavior_combo_instance_id: 'bci:dev', behavior_node_id: 'implement', behavior_combo_def_version: D })
  const ds = [dev, dispatch('v1', 3, { mode: 'implement', ...inV('impl') }), execute('impl_error'), outcomeRec()]
  const landing = outcomeLandingOf(ds[2]!, ds)
  assert.equal(landing.kind, 'recommend')
  assert.equal(landing.kind === 'recommend' ? landing.author.dispatch_id : undefined, 'd1')
  assert.equal(outcomeNeedsUser(ds[2]!, ds), false)
  assert.deepEqual(codesFor(ds), [])
})

test('F016-CODE-074：推荐应落而记录不在（propose 被拒 / 原作者没有组合）→ verify_needs_user、实例停在执行节点；推荐被拒仍算已落', () => {
  const ds = [dispatch('v1', 3, { mode: 'implement', ...inV('impl') }), execute('test_error')]
  assert.equal(outcomeLandingOf(ds[1]!, ds).kind, 'recommend', '路由仍是回到验证实现的原作者')
  assert.equal(outcomeNeedsUser(ds[1]!, ds), true)
  assert.deepEqual(codesFor(ds), ['verify_needs_user'])
  const inst = comboStateOf({ dispatches: ds, executions: ds.map(d => exec(d.dispatch_id)) }).find(i => i.id === 'bci:v0')
  assert.deepEqual(inst?.next, { nodeId: 'execute', behavior: 'execute', parked: true })
  const rejected = [...ds, outcomeRec('cancelled')]
  assert.equal(outcomeNeedsUser(rejected[1]!, rejected), false, '用户撤销了推荐：记录在，不再提醒')
  assert.deepEqual(codesFor(rejected), [])
})

test('F016-CODE-072：原作者不取失败的派工（越轨失败的验证实现）；只有失败的派工 → 落不了、交给用户', () => {
  const ok = dispatch('v1', 3, { mode: 'implement', ...inV('impl') })
  const failed = dispatch('v2', 5, { mode: 'implement', ...inV('impl'), state: 'failed', failure_code: 'track_violation' } as Partial<Dispatch>)
  const ds = [ok, failed, execute('test_error')]
  const landing = outcomeLandingOf(ds[2]!, ds)
  assert.equal(landing.kind === 'recommend' ? landing.author.dispatch_id : landing.kind, 'v1')
  const onlyFailed = [failed, execute('test_error')]
  assert.equal(outcomeLandingOf(onlyFailed[1]!, onlyFailed).kind, 'user')
  // 实例派生同口径：推荐已落而被撤销后，下一节点的原作者也不是失败派工的成员。
  const withRec = [...ds, outcomeRec('cancelled')]
  const inst = comboStateOf({ dispatches: withRec, executions: withRec.map(d => exec(d.dispatch_id)) }).find(i => i.id === 'bci:v0')
  assert.deepEqual(inst?.next, { nodeId: 'impl', behavior: 'implement', author: 'par-v1' })
})
