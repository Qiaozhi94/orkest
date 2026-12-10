/**
 * F016-CODE-051 — 推荐确认沿出边归属（`assignComboViaEdge`）按**目标行为**匹配边，显式区分跨组合 `{ combo }` 与绑定实例 `{ bound }`：
 * 不能遇到第一条对象形态的边就新开实例；能匹配的出边不止一条且落点不同（执行节点的 impl_error / test_error 都通向「实现」）→ 无法判定，
 * 交回调用方按直接派工规则归属（系统出边的推荐落下时已预置归属，不走这里）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { BEHAVIOR_COMBO, assignComboViaEdge } from '../src/index.ts'
import type { Dispatch } from '../src/index.ts'

const V = BEHAVIOR_COMBO.verify.version

const execute: Dispatch = {
  dispatch_id: 'x', room_id: 'r', task_id: 'task', origin: 'user', target_participant_id: 'par-x', combo_snapshot: { combo_ref: 'codex/x/y/z' },
  instruction: 'i', context_sources: [], adoption: 'pending', state: 'settled', idempotency_key: 'x', created_at: '2026-10-09T08:00:00.000Z', mode: 'execute',
  behavior_combo_instance_id: 'bci:v', behavior_node_id: 'execute', behavior_combo_def_version: V, track: 'test', behavior_bound_instance_id: 'bci:dev',
}

test('执行节点：没有通向「检视」的出边 → 不沿出边（不因遇到 {bound} 边就新开开发实例）', () => {
  assert.equal(assignComboViaEdge(execute, { dispatchId: 'rec', behavior: 'verify' }), undefined)
})

test('执行节点：通向「实现」的出边有两条且落点不同（绑定实例 / 本实例验证实现）→ 无法判定，不新开实例', () => {
  assert.equal(assignComboViaEdge(execute, { dispatchId: 'rec', behavior: 'implement' }), undefined)
})
