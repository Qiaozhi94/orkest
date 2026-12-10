/**
 * F016-CODE-010 — 「回到实现」的检视意见只取**推出这次实现的那次**不通过检视：
 * - 推荐来的实现：父派工就是该检视（同实例、不通过）才算 fail 边；父派工是别的（执行节点的 impl_error / test_error 推荐）→ 不是 fail 边，
 *   不装配实例里更早、已处理过的检视与被取代的实现结果；
 * - 直接派到实现节点的：只有实例在它之前**最近一次结算**的就是不通过检视（实例的 next 由它推出）才算；之后已有返工结算 → 不算。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { BEHAVIOR_COMBO, failEdgeVerifyOf } from '../src/index.ts'
import type { ComboStateInput, Dispatch, ExecutionRef, HandoffSuggestion, WorkMode } from '../src/index.ts'

const t = (min: number) => new Date(Date.UTC(2026, 9, 4, 8, min)).toISOString()
const DEV = BEHAVIOR_COMBO.develop.version
const VER = BEHAVIOR_COMBO.verify.version

function dispatch(id: string, mode: WorkMode, min: number, over: Partial<Dispatch> = {}): Dispatch {
  return {
    dispatch_id: id, room_id: 'r', task_id: 'task', origin: 'user', target_participant_id: `par-${id}`, combo_snapshot: { combo_ref: 'codex/x/y/z' },
    instruction: 'i', context_sources: [], adoption: 'pending', state: 'settled', idempotency_key: id, created_at: t(min), submitted_at: t(min + 1),
    settled_at: t(min + 2), mode, ...over,
  }
}
const pending = { state: 'pending_start' as const, submitted_at: undefined, settled_at: undefined }
const inDev = (node: 'implement' | 'verify') => ({ behavior_combo_instance_id: 'bci:a', behavior_node_id: node, behavior_combo_def_version: DEV })
const inVer = (node: string) => ({ behavior_combo_instance_id: 'bci:v', behavior_node_id: node, behavior_combo_def_version: VER, track: 'test' as const, behavior_bound_instance_id: 'bci:a' })
const exec = (d: string): ExecutionRef => ({
  execution_id: `exe-${d}`, dispatch_id: d, sequence: 1, executor_id: 'codex', runtime_id: 'local', executor_session_id: `ses-${d}`, observed_state: 'completed',
  cold_start: true, last_observed_at: t(0), host_tools_available: ['handoff'],
})
const failVerdict = (d: string): HandoffSuggestion => ({
  id: `hs-${d}`, dispatch_id: d, execution_id: `exe-${d}`, call_seq: 1, args: { reason: 'r', action: 'next_member', mode: 'implement' }, verdict: 'accepted', reasons: [], observed_via: 'callback', created_at: t(0),
})
const input = (dispatches: Dispatch[], failed: string[]): ComboStateInput =>
  ({ dispatches, executions: dispatches.map(d => exec(d.dispatch_id)), handoffSuggestions: failed.map(failVerdict) })

// 开发实例：实现 a → 检视 v1 不通过 → 沿 fail 边返工 r（已结算）。
const a = dispatch('a', 'implement', 10, inDev('implement'))
const v1 = dispatch('v1', 'verify', 20, { ...inDev('verify'), subject_dispatch_id: 'a' })
const r = dispatch('r', 'implement', 30, { ...inDev('implement'), parent_dispatch_id: 'v1', origin: 'member_recommended' })
const x = dispatch('x', 'execute', 40, { ...inVer('execute') })

test('impl_error 推荐（父派工是执行节点）回到开发「实现」：不是 fail 边，不取实例里更早的检视', () => {
  const back = dispatch('back', 'implement', 50, { ...inDev('implement'), parent_dispatch_id: 'x', origin: 'system_recommended', ...pending })
  assert.equal(failEdgeVerifyOf(back, input([a, v1, r, x, back], ['v1'])), undefined)
})

test('test_error 推荐回到「验证实现」：验证实例里有过不通过的检视也不取', () => {
  const vi = dispatch('vi', 'implement', 12, inVer('impl'))
  const vr = dispatch('vr', 'verify', 14, { ...inVer('review'), subject_dispatch_id: 'vi' })
  const vi2 = dispatch('vi2', 'implement', 16, { ...inVer('impl'), parent_dispatch_id: 'vr' })
  const back = dispatch('back', 'implement', 50, { ...inVer('impl'), parent_dispatch_id: 'x', origin: 'system_recommended', ...pending })
  assert.equal(failEdgeVerifyOf(back, input([vi, vr, vi2, x, back], ['vr'])), undefined)
  assert.equal(failEdgeVerifyOf(vi2, input([vi, vr, vi2], ['vr']))?.dispatch_id, 'vr', '父派工是该检视：照旧是 fail 边')
})

test('直接派到实现节点：实例最近一次结算已是返工 → 不再取那次已处理过的检视', () => {
  const direct = dispatch('d', 'implement', 50, { ...inDev('implement'), ...pending })
  assert.equal(failEdgeVerifyOf(direct, input([a, v1, r, direct], ['v1'])), undefined)
  const early = dispatch('e', 'implement', 25, { ...inDev('implement'), ...pending })
  assert.equal(failEdgeVerifyOf(early, input([a, v1, early], ['v1']))?.dispatch_id, 'v1', '实例 next 由该检视推出：是 fail 边')
})
