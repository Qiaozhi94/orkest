/**
 * F004-CODE-006：可 @ 的对象——Room 里 active 的成员在前，其余执行组合（还没有 active 默认成员的）在后。
 * 编号成员（验证 / 调研建的）和已 left 的成员不占用组合的默认成员入口。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { ComboOption, Dispatch, RoomParticipant, RoomView } from '@qiaozhi/orkest-core-service/types'

import { draftTargetOf } from '../src/client/draft-model.ts'
import { currentRecipientsOf, isLeadCandidate, roomLeadOf, targetsOf } from '../src/client/targets.ts'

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

test('编号成员已退出：解释不可选原因，仍可通过组合找到默认成员', () => {
  const choices = targetsOf(view([par('par_v', 'left')], [{ dispatch_id: 'd1', target_participant_id: 'par_v', mode: 'verify', state: 'cancelled' }]), combos)
  assert.deepEqual(choices.map(t => [t.key, t.disabledReason]), [['p:par_v', '成员已退出此会话'], [`c:${X}`, undefined]])
})

test('BUG-20261211010：主理人默认是首位收件人，可显式改为其他在场成员', () => {
  const first = par('par_z')
  const second = par('par_a')
  const initial = { ...view([second, first], []), messages: [{ message_id: 'm', room_id: 'r', seq: 1, author_participant_id: 'u', body: '开始', mentions: [first.participant_id], body_digest: 'd', created_at: T(0) }] }
  const room = { room_id: 'r', title: '会话', state: 'active' as const, created_at: T(0), lead_participant_id: second.participant_id }
  assert.equal(roomLeadOf(initial, targetsOf(initial, combos))?.key, 'p:par_z')
  assert.equal(roomLeadOf({ ...initial, room }, targetsOf(initial, combos))?.key, 'p:par_a')
  const departed = { ...initial, room, participants: [{ ...second, state: 'left' as const }, first] }
  assert.equal(roomLeadOf(departed, targetsOf(departed, combos))?.key, 'p:par_z')
})

test('组合已有 active 的默认成员：不再作为新组合出现（再次 @ 走成员）', () => {
  const keys = targetsOf(view([par('par_d')], [{ dispatch_id: 'd1', target_participant_id: 'par_d', mode: 'implement' }]), combos).map(t => t.key)
  assert.deepEqual(keys, ['p:par_d'])
})

test('F062：检视与历史编号可显式 @，不会成为主理人、默认续聊或挤占普通组合', () => {
  const reviewer = { ...par('par_review'), role: 'reviewer' as const }
  const history = par('par_old')
  const v = view([reviewer, history], [
    { target_participant_id: 'par_review', mode: 'verify' },
    { target_participant_id: 'par_old', mode: 'verify' },
  ])
  const choices = targetsOf(v, combos)
  assert.deepEqual(choices.map(t => t.label), ['gpt high · 检视', 'gpt high #2', 'Codex · gpt high'])
  const draft = draftTargetOf(v.dispatches[0]!, v)
  assert.equal(draft.role, 'reviewer')
  assert.match(draft.label, / · 检视$/u)
  assert.equal(roomLeadOf(v, choices), undefined)
  assert.deepEqual(currentRecipientsOf({ messageId: 'm', targets: choices.slice(0, 2) }, v, choices), [])
  const mixed = { ...v, participants: [...v.participants, par('par_main')],
    room: { room_id: 'r', title: '会话', state: 'active' as const, created_at: T(0), lead_participant_id: 'par_review' } }
  const targets = targetsOf(mixed, combos)
  assert.deepEqual(targets.filter(isLeadCandidate).map(t => t.key), ['p:par_main'])
  assert.equal(roomLeadOf(mixed, targets)?.key, 'p:par_main')
})

test('F062：投影角色优先，历史 execute 参与者不成为主理人，已退出成员保留原因', () => {
  const regular = { ...par('par_default'), role: 'default' as const }
  const left = { ...par('par_left', 'left'), role: 'reviewer' as const }
  const v = view([regular, left, par('par_test')], [
    { target_participant_id: 'par_default', mode: 'verify' },
    { target_participant_id: 'par_test', mode: 'execute' },
  ])
  const choices = targetsOf(v, combos)
  assert.deepEqual(choices.filter(isLeadCandidate).map(t => t.label), ['gpt high'])
  assert.equal(choices[1]?.disabledReason, '成员已退出此会话')
  assert.equal(choices[2]?.label, 'gpt high #2')
})
