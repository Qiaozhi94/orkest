/**
 * F005 T011 / FR-005 / AC-005 / DR-001 — 推荐派工的状态与结果（design §3 / DQ-018、spec FR-005）。
 *
 * 只允许 proposed → pending_start / cancelled；其余从 proposed 出发的转移一律拒绝；`proposed` 不算在飞（在飞清单保持
 * [pending_start, submitted]）；确认 / 修改后确认 / 拒绝 / 过期落 recommendation_outcome，前提已变 / 目标在飞保持 proposed。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { DISPATCH_STATES, inFlightDispatchOf, recommendationTransition, transitionDispatch } from '../src/index.ts'

test('proposed 是合法状态；从 proposed 出发的非法转移（直接交付 / 结算 / 撤销）一律拒绝', () => {
  assert.ok((DISPATCH_STATES as readonly string[]).includes('proposed'))
  for (const event of [{ type: 'handed_off' }, { type: 'cancel' }, { type: 'start_interrupted' }, { type: 'execution_settled', settlement: { state: 'settled', adoption: 'pending' } }] as const) {
    assert.equal(transitionDispatch({ state: 'proposed' }, event as never).ok, false, event.type)
  }
  assert.equal(transitionDispatch({ state: 'pending_start' }, { type: 'confirm' }).ok, false, '确认只对 proposed 有效')
})

test('proposed 不算在飞：同一成员有待确认推荐时仍可派工', () => {
  const dispatches = [{ target_participant_id: 'p', state: 'proposed' as const }]
  assert.equal(inFlightDispatchOf('p', dispatches), undefined)
})

test('确认 / 修改后确认 / 拒绝 / 过期 → 状态与 recommendation_outcome', () => {
  assert.deepEqual(recommendationTransition('proposed', { type: 'confirm', modified: false }), { ok: true, next: { state: 'pending_start', recommendation_outcome: 'accepted_as_is' } })
  assert.deepEqual(recommendationTransition('proposed', { type: 'confirm', modified: true }), { ok: true, next: { state: 'pending_start', recommendation_outcome: 'accepted_modified' } })
  assert.deepEqual(recommendationTransition('proposed', { type: 'reject' }), { ok: true, next: { state: 'cancelled', recommendation_outcome: 'rejected' } })
  assert.deepEqual(recommendationTransition('proposed', { type: 'expire' }), { ok: true, next: { state: 'cancelled', recommendation_outcome: 'expired' } })
})

test('前提已变 / 目标在飞：拒绝确认并保持 proposed（typed rejection 带规则码）', () => {
  assert.deepEqual(recommendationTransition('proposed', { type: 'precondition_changed', rule: 'quota_exhausted' }), { ok: false, rejection: { code: 'precondition_changed', rule: 'quota_exhausted' } })
  assert.deepEqual(recommendationTransition('proposed', { type: 'member_in_flight' }), { ok: false, rejection: { code: 'member_in_flight' } })
})

test('已不是 proposed（已确认 / 已拒绝 / 已过期）→ not_proposed', () => {
  for (const state of ['pending_start', 'submitted', 'cancelled', 'settled', 'failed'] as const) {
    assert.deepEqual(recommendationTransition(state, { type: 'confirm', modified: false }), { ok: false, rejection: { code: 'not_proposed' } }, state)
    assert.deepEqual(recommendationTransition(state, { type: 'expire' }), { ok: false, rejection: { code: 'not_proposed' } }, state)
    assert.deepEqual(recommendationTransition(state, { type: 'member_in_flight' }), { ok: false, rejection: { code: 'not_proposed' } }, `${state}：先判是否仍待确认，再报在飞`)
  }
})
