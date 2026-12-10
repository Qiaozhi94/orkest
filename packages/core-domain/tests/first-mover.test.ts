/**
 * F005 T014 / FR-011 / AC-010 / DR-005 / TR-003 — 先手推荐率（design §6、DOC-067 / 087）。
 *
 * 分母 = recommendation_outcome 非空的推荐派工（含 expired）；分子 = 其中 accepted_as_is、落在「下一条消息」之前、且不是用户发起的
 * 协调调用产生的。排除 discuss、确认后以额度 / 登录失败的派工。「下一条消息」= 参照时刻之后同一 Task（无 Task 时同一 Room）
 * 第一条用户消息；参照时刻取父派工 settled_at，组级推荐取组内最晚 settled_at。历史派工不回填，天然不在分母。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { firstMoverRate } from '../src/index.ts'
import type { FirstMoverInput } from '../src/index.ts'

const t = (min: number) => new Date(Date.UTC(2026, 8, 25, 8, min)).toISOString()
const USER = 'par-user'

function base(): { rooms: FirstMoverInput['rooms']; participants: FirstMoverInput['participants'] } {
  return {
    rooms: [{ room_id: 'r', task_id: 'task' }, { room_id: 'bare' }],
    participants: [{ participant_id: USER, room_id: 'r', kind: 'user' }, { participant_id: 'par-bare-user', room_id: 'bare', kind: 'user' }, { participant_id: 'agent', room_id: 'r', kind: 'agent' }],
  }
}
const parent = (id: string, settled: number, extra: Record<string, unknown> = {}) =>
  ({ dispatch_id: id, room_id: 'r', task_id: 'task', state: 'settled', created_at: t(settled - 1), settled_at: t(settled), ...extra })
const rec = (id: string, parentId: string, created: number, outcome: string | undefined, extra: Record<string, unknown> = {}) =>
  ({ dispatch_id: id, room_id: 'r', task_id: 'task', parent_dispatch_id: parentId, origin: 'member_recommended', state: 'pending_start', mode: 'verify', created_at: t(created), recommendation: { source: 'member', rule: 'member_handoff' }, ...(outcome === undefined ? {} : { recommendation_outcome: outcome }), ...extra })
const msg = (id: string, at: number, author = USER, room = 'r') => ({ message_id: id, room_id: room, author_participant_id: author, created_at: t(at) })

test('原样确认且早于下一条消息 → 分子；过期计入分母；未处理（outcome 为空）不计', () => {
  const input: FirstMoverInput = {
    ...base(),
    dispatches: [parent('p1', 10), rec('a', 'p1', 11, 'accepted_as_is'), parent('p2', 20), rec('b', 'p2', 21, 'expired', { state: 'cancelled' }), parent('p3', 30), rec('c', 'p3', 31, undefined, { state: 'proposed' })],
    messages: [msg('m-late', 40)],
  }
  assert.deepEqual(firstMoverRate(input), { numerator: 1, denominator: 2, rate: 0.5 })
})

test('推荐落库之前用户已经开口 → 不进分子；agent 发的消息不算「下一条消息」', () => {
  const input: FirstMoverInput = {
    ...base(),
    dispatches: [parent('p1', 10), rec('a', 'p1', 13, 'accepted_as_is')],
    messages: [msg('agent-talk', 11, 'agent'), msg('user-first', 12)],
  }
  assert.deepEqual(firstMoverRate(input), { numerator: 0, denominator: 1, rate: 0 })
  const onlyAgent: FirstMoverInput = { ...input, messages: [msg('agent-talk', 11, 'agent')] }
  assert.deepEqual(firstMoverRate(onlyAgent), { numerator: 1, denominator: 1, rate: 1 }, '只有 agent 说过话：用户还没开口')
})

test('修改后确认 / 拒绝只计分母；用户发起的协调推荐不进分子（系统发起的进）', () => {
  const input: FirstMoverInput = {
    ...base(),
    dispatches: [
      parent('p1', 10), rec('mod', 'p1', 11, 'accepted_modified'), rec('rej', 'p1', 11, 'rejected', { state: 'cancelled' }),
      rec('user-coord', 'p1', 12, 'accepted_as_is', { origin: 'coordinator_recommended', recommendation: { source: 'coordinator', rule: 'coordinator', coordinator_call_id: 'cc-user' } }),
      rec('sys-coord', 'p1', 12, 'accepted_as_is', { origin: 'coordinator_recommended', recommendation: { source: 'coordinator', rule: 'coordinator', coordinator_call_id: 'cc-sys' } }),
    ],
    messages: [],
    coordinatorCalls: [{ id: 'cc-user', initiated_by: 'user' }, { id: 'cc-sys', initiated_by: 'system' }],
  }
  assert.deepEqual(firstMoverRate(input), { numerator: 1, denominator: 4, rate: 0.25 })
})

test('排除：discuss 模式、确认后以额度 / 登录失败（rate_limited / not_signed_in）', () => {
  const input: FirstMoverInput = {
    ...base(),
    dispatches: [
      parent('p1', 10), rec('talk', 'p1', 11, 'accepted_as_is', { mode: 'discuss' }),
      rec('quota', 'p1', 11, 'accepted_as_is', { state: 'failed', failure_code: 'rate_limited' }),
      rec('login', 'p1', 11, 'accepted_as_is', { state: 'failed', failure_code: 'not_signed_in' }),
      rec('other-fail', 'p1', 11, 'accepted_as_is', { state: 'failed', failure_code: 'protocol' }),
    ],
    messages: [],
  }
  assert.deepEqual(firstMoverRate(input), { numerator: 1, denominator: 1, rate: 1 })
})

test('组级推荐以组内最晚 settled_at 为参照（DOC-087）：组内其它成员还在跑时用户说的话不算「推荐之后」', () => {
  const g = (id: string, settled: number) => parent(id, settled, { source_message_id: 'group-msg' })
  const input: FirstMoverInput = {
    ...base(),
    dispatches: [g('early', 10), g('late', 20), rec('merged', 'early', 21, 'accepted_as_is', { recommendation: { source: 'member', rule: 'arbitration_merge' } })],
    messages: [msg('between', 15), msg('after', 30)],
  }
  assert.deepEqual(firstMoverRate(input), { numerator: 1, denominator: 1, rate: 1 }, '按最早派工算会把 15 分的消息误当成推荐之后的「下一条消息」')
})

test('无 Task 的 Room：以 Room 为范围找下一条消息；没有推荐时 rate 为 undefined', () => {
  const input: FirstMoverInput = {
    ...base(),
    dispatches: [{ ...parent('p', 10), room_id: 'bare', task_id: undefined }, { ...rec('a', 'p', 12, 'accepted_as_is'), room_id: 'bare', task_id: undefined }],
    messages: [msg('other-room', 11), msg('bare-first', 11, 'par-bare-user', 'bare')],
  }
  assert.deepEqual(firstMoverRate(input), { numerator: 0, denominator: 1, rate: 0 })
  const otherScopeOnly: FirstMoverInput = { ...input, messages: [msg('other-room', 11)] }
  assert.deepEqual(firstMoverRate(otherScopeOnly), { numerator: 1, denominator: 1, rate: 1 }, '别的 Task / Room 的消息不是「下一条消息」')
  assert.deepEqual(firstMoverRate({ ...base(), dispatches: [], messages: [] }), { numerator: 0, denominator: 0, rate: undefined })
})

test('F005-CODE-022：系统协调推荐（冲突）经 CoordinatorCall.group_id 取组内最晚 settled_at 为参照', () => {
  const g = (id: string, settled: number) => parent(id, settled, { source_message_id: 'group-msg' })
  const input: FirstMoverInput = {
    ...base(),
    dispatches: [g('early', 10), g('late', 20), rec('coord', 'early', 21, 'accepted_as_is', { origin: 'coordinator_recommended', recommendation: { source: 'coordinator', rule: 'coordinator', coordinator_call_id: 'cc-g' } })],
    messages: [msg('between', 15)],
    coordinatorCalls: [{ id: 'cc-g', initiated_by: 'system', group_id: 'group-msg' }],
  }
  assert.deepEqual(firstMoverRate(input), { numerator: 1, denominator: 1, rate: 1 }, '15 分的消息早于组内最晚结算（20 分），不是推荐之后的「下一条消息」')
  const noGroup: FirstMoverInput = { ...input, coordinatorCalls: [{ id: 'cc-g', initiated_by: 'system' }] }
  assert.deepEqual(firstMoverRate(noGroup), { numerator: 0, denominator: 1, rate: 0 }, '没有 group_id 时按父派工（10 分）参照，15 分的消息算推荐之后')
})
