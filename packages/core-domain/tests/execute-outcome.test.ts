/**
 * F016 T016（`FR-009`, `FR-010`, `AC-012`；design §3「推荐的来源」、§5「推进机制的修改」1）。
 *
 * - 执行节点的具名结果只看 `Dispatch.node_outcome`（插件核对原始事件后经 Core `recordOutcome` 写入）；成员的 `done` 不是执行结论。
 * - 推进：`pass` → 结束；`test_error` → 回到验证实现（原作者）；`impl_error` → 绑定开发实例（不在本实例推进）；`user` 出边 → 停在执行节点。
 * - 提醒（派生，不落盘）：执行无结果 → `execute_awaiting_check`；结果的出边为 `user` → `verify_needs_user`（带结果）。
 * - 推荐来源只追加 `system_recommended` / `capability_recommended`；先手推荐率排除 `source` 为 `system` / `capability` 的推荐。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { BEHAVIOR_COMBO, DISPATCH_ORIGINS, RECOMMENDATION_RULES, attentionItems, comboStateOf, firstMoverRate } from '../src/index.ts'
import type { CoreSnapshot, Dispatch, EdgeOutcome, ExecutionRef, HandoffSuggestion, WorkMode } from '../src/index.ts'

const V = BEHAVIOR_COMBO.verify.version
const t = (min: number) => new Date(Date.UTC(2026, 9, 9, 8, min)).toISOString()
const NOW = Date.UTC(2026, 9, 9, 10, 0)

function dispatch(id: string, mode: WorkMode, min: number, node: string, over: Partial<Dispatch> = {}): Dispatch {
  return {
    dispatch_id: id, room_id: 'r', task_id: 'task', origin: 'user', target_participant_id: `par-${id}`, combo_snapshot: { combo_ref: 'claude-code/x', combo_label: 'Claude' },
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
const outcome = (o: EdgeOutcome): Dispatch['node_outcome'] => ({ outcome: o, source: 'evidence_check', check_ref: 'check:exe-v3', recorded_at: t(20) })

function chain(execOutcome?: EdgeOutcome): Dispatch[] {
  return [
    dispatch('v0', 'implement', 0, 'design'), dispatch('v1', 'implement', 3, 'impl'), dispatch('v2', 'verify', 6, 'review'),
    dispatch('v3', 'execute', 9, 'execute', execOutcome === undefined ? {} : { node_outcome: outcome(execOutcome) }),
  ]
}
const stateOf = (ds: Dispatch[]) => comboStateOf({ dispatches: ds, executions: ds.map(d => exec(d.dispatch_id)), handoffSuggestions: [done('v2'), done('v3')] })[0]

test('执行节点按 node_outcome 推进：pass 结束、test_error 回到验证实现原作者、impl_error / user 不在本实例推进', () => {
  assert.equal(stateOf(chain('pass'))?.ended, true)
  // recordOutcome 已落的返工推荐（proposed，父派工 = 执行派工）；记录不在 = 落不了、停在执行节点（F016-CODE-074）。
  const landed = dispatch('rec', 'implement', 30, 'impl', { origin: 'system_recommended', parent_dispatch_id: 'v3', state: 'proposed' })
  assert.deepEqual(stateOf([...chain('test_error'), landed])?.next, { nodeId: 'impl', behavior: 'implement', author: 'par-v1' })
  assert.deepEqual(stateOf(chain('test_error'))?.next, { nodeId: 'execute', behavior: 'execute', parked: true })
  for (const o of ['impl_error', 'env_error', 'design_defect', 'evidence_incomplete'] as const) {
    const s = stateOf(chain(o))
    assert.equal(s?.ended, false, o)
    // F016-CODE-020：交给用户（夹具里绑定实例没有派工，impl_error 落不了推荐，同样交给用户）→ 用户可显式归入再派执行（parked）。
    assert.deepEqual(s?.next, { nodeId: 'execute', behavior: 'execute', parked: true }, `${o}：停在执行节点，下一节点仍是执行（只经显式归入）`)
  }
  const none = stateOf(chain())
  assert.deepEqual([none?.currentNode, none?.ended, none?.next], ['execute', false, { nodeId: 'execute', behavior: 'execute', parked: true }], '无结论：成员的 done 不推进')
})

function snapshot(ds: Dispatch[]): CoreSnapshot {
  return {
    tasks: [{ task_id: 'task', goal: 'g', lifecycle: 'open', created_at: t(0), updated_at: t(0) } as never],
    rooms: [{ room_id: 'r', task_id: 'task', title: 'r', state: 'active', created_at: t(0) } as never],
    participants: [], messages: [], dispatches: ds, executions: ds.map(d => exec(d.dispatch_id)), operations: [], handoffSuggestions: ds.map(d => done(d.dispatch_id)),
  }
}

test('提醒：执行无结论 → execute_awaiting_check；结果交给用户 → verify_needs_user（带结果），不出「认为无需下一步」', () => {
  const awaiting = attentionItems(snapshot(chain().slice(3)), NOW)
  assert.deepEqual(awaiting.map(i => [i.code, i.sourceKey]), [['execute_awaiting_check', 'done:v3']])
  const user = attentionItems(snapshot(chain('evidence_incomplete').slice(3)), NOW)
  assert.deepEqual(user.map(i => i.code), ['verify_needs_user'])
  assert.match(user[0]!.summary, /证据不完整/u)
  assert.deepEqual(attentionItems(snapshot(chain('pass').slice(3)), NOW), [], '通过：实例结束，无提醒')
  const unbound = chain('impl_error').slice(3).map(d => { const { behavior_bound_instance_id: _, ...rest } = d; return rest as Dispatch })
  assert.deepEqual(attentionItems(snapshot(unbound), NOW).map(i => i.code), ['verify_needs_user'], '实现错但没有绑定开发实例：同样交给用户')
})

test('推荐来源只追加；先手推荐率排除 system / capability 来源的推荐', () => {
  assert.deepEqual(DISPATCH_ORIGINS.slice(-2), ['system_recommended', 'capability_recommended'])
  assert.deepEqual(RECOMMENDATION_RULES.slice(-2), ['system_edge', 'capability_request'])
  const rec = (id: string, source: 'member' | 'system' | 'capability') => ({
    dispatch_id: id, room_id: 'r', task_id: 'task', state: 'settled', created_at: t(1), mode: 'implement', recommendation_outcome: 'accepted_as_is',
    recommendation: { rule: source === 'member' ? 'member_handoff' : source === 'system' ? 'system_edge' : 'capability_request', source },
  })
  const rate = firstMoverRate({ rooms: [{ room_id: 'r', task_id: 'task' }], participants: [], messages: [], dispatches: [rec('m', 'member'), rec('s', 'system'), rec('c', 'capability')] })
  assert.equal(rate.denominator, 1, '分母只含成员推荐；system / capability 来源不进分母（也就进不了分子）')
})
