/**
 * F004-CODE-006：可 @ 的对象——Room 里 active 的成员在前，其余执行组合（还没有 active 默认成员的）在后。
 * 编号成员（验证 / 调研建的）和已 left 的成员不占用组合的默认成员入口。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { ComboOption, Dispatch, RoomParticipant, RoomView } from '@qiaozhi/orkest-core-service/types'

import { targetsOf } from '../src/client/targets.ts'

const T = (s: number) => new Date(Date.UTC(2026, 8, 25, 10, 0, s)).toISOString()
const X = 'codex/cli/gpt/high'
const combos = [{ comboRef: X, comboLabel: 'Codex · gpt high', executorId: 'codex' }] as unknown as ComboOption[]

function view(participants: RoomParticipant[], dispatches: Partial<Dispatch>[]): RoomView {
  return {
    room: null, messages: [], executions: [], timeline: [], attention: [], coordinatorCalls: [], participants,
    dispatches: dispatches.map(d => ({ room_id: 'r', origin: 'user', combo_snapshot: { combo_ref: X, model: 'gpt', effort: 'high' }, instruction: 'i', context_sources: [], adoption: 'pending', state: 'settled', idempotency_key: 'k', created_at: T(1), ...d })) as Dispatch[],
  }
}
const par = (id: string, state: RoomParticipant['state'] = 'active'): RoomParticipant => ({ participant_id: id, room_id: 'r', kind: 'agent', combo_ref: X, state, joined_at: T(1) })

test('组合只有编号成员（验证派工建的）时，仍能按组合 @ 到它的默认成员；编号成员以「#n」列在成员里', () => {
  const keys = targetsOf(view([par('par_v')], [{ dispatch_id: 'd1', target_participant_id: 'par_v', mode: 'verify' }]), combos).map(t => [t.key, t.label])
  assert.deepEqual(keys, [['p:par_v', 'gpt high #2'], [`c:${X}`, 'Codex · gpt high']])
})

test('编号成员已 left：组合照样可 @（默认成员入口），left 成员不在列表里', () => {
  const keys = targetsOf(view([par('par_v', 'left')], [{ dispatch_id: 'd1', target_participant_id: 'par_v', mode: 'verify', state: 'cancelled' }]), combos).map(t => t.key)
  assert.deepEqual(keys, [`c:${X}`])
})

test('组合已有 active 的默认成员：不再作为新组合出现（再次 @ 走成员）', () => {
  const keys = targetsOf(view([par('par_d')], [{ dispatch_id: 'd1', target_participant_id: 'par_d', mode: 'implement' }]), combos).map(t => t.key)
  assert.deepEqual(keys, ['p:par_d'])
})
