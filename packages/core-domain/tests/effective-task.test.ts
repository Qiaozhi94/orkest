/**
 * F011 T006（`FR-013`、`AC-013`；design §2「有效任务」、§3 清单 #1–#4）——有效任务 = Room 现属任务（不读记录上的 `task_id` 快照）；
 * core-domain 的提醒（范围、`advanced`、定位）、先手推荐范围按它取数。转成任务的 Room 里，独立期记录（快照无 `task_id`）落进任务范围。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { advanced, attentionItems, effectiveTaskOf, firstMoverRate, scopeKeyOf } from '../src/index.ts'
import type { CoordinatorCall, CoreSnapshot, Dispatch, ExecutionRef } from '../src/index.ts'

const t = (min: number) => new Date(Date.UTC(2026, 9, 12, 8, min)).toISOString()
const NOW = Date.UTC(2026, 9, 12, 9, 0)

const ROOMS = [
  { room_id: 'r_conv', task_id: 'T' }, // 独立期之后转成任务 T
  { room_id: 'r_main', task_id: 'T' },
  { room_id: 'r_solo' }, // 仍是独立会话
]

test('有效任务 = Room 现属任务；记录上的 task_id 快照不参与；Room 不存在按无任务', () => {
  assert.equal(effectiveTaskOf({ room_id: 'r_conv' }, ROOMS), 'T')
  assert.equal(effectiveTaskOf({ room_id: 'r_conv', task_id: undefined } as { room_id: string; task_id?: string }, ROOMS), 'T', '独立期快照为空，按现属任务')
  assert.equal(effectiveTaskOf({ room_id: 'r_solo', task_id: 'STALE' } as { room_id: string; task_id?: string }, ROOMS), undefined, '快照不参与')
  assert.equal(effectiveTaskOf({ room_id: 'missing' }, ROOMS), undefined)
  assert.equal(effectiveTaskOf({ room_id: 'r_main' }, new Map([['r_main', 'T']])), 'T', '也接受预建索引')
})

test('范围键：有任务 task:<id>，无任务 room:<id>；同任务的不同 Room 同一范围', () => {
  assert.equal(scopeKeyOf({ room_id: 'r_conv' }, ROOMS), 'task:T')
  assert.equal(scopeKeyOf({ room_id: 'r_main' }, ROOMS), 'task:T')
  assert.equal(scopeKeyOf({ room_id: 'r_solo' }, ROOMS), 'room:r_solo')
})

function snapshot(parts: Partial<CoreSnapshot>): CoreSnapshot {
  return {
    tasks: [{ task_id: 'T', goal: 'g', lifecycle: 'open', work_state: 'idle', pinned: false, starred: false, created_at: t(0), updated_at: t(0) }],
    rooms: [
      { room_id: 'r_conv', task_id: 'T', title: 'conv', state: 'active', created_at: t(0), linked_at: t(5) },
      { room_id: 'r_main', task_id: 'T', title: 'main', state: 'active', created_at: t(0) },
    ],
    participants: [], messages: [], dispatches: [], executions: [], operations: [], ...parts,
  }
}
const dispatch = (id: string, over: Partial<Dispatch> = {}): Dispatch => ({
  dispatch_id: id, room_id: 'r_conv', origin: 'user', target_participant_id: `par-${id}`, combo_snapshot: { combo_ref: 'codex/x/y/z', combo_label: 'Codex' },
  instruction: 'i', context_sources: [], adoption: 'pending', state: 'settled', idempotency_key: id, created_at: t(1), submitted_at: t(2), settled_at: t(3), ...over,
})
const exec = (d: string): ExecutionRef => ({
  execution_id: `exe-${d}`, dispatch_id: d, sequence: 1, executor_id: 'codex', runtime_id: 'local', executor_session_id: `ses-${d}`, observed_state: 'completed',
  cold_start: true, last_observed_at: t(3), host_tools_available: ['handoff'],
})

test('#1 advanced：独立期派工（快照无 task_id）在同任务另一 Room 有更晚提交时视为推进；任务关闭亦然', () => {
  const old = dispatch('old')
  const later = dispatch('new', { room_id: 'r_main', task_id: 'T', created_at: t(10), submitted_at: t(11), state: 'submitted', settled_at: undefined })
  assert.equal(advanced(snapshot({ dispatches: [old] }), old, t(3)), false)
  assert.equal(advanced(snapshot({ dispatches: [old, later] }), old, t(3)), true, '同一有效任务内的新提交')
  const closed = snapshot({ dispatches: [old], tasks: [{ ...snapshot({}).tasks[0]!, lifecycle: 'closed' }] })
  assert.equal(advanced(closed, old, t(3)), true, '有效任务已关闭')
})

test('#1 提醒定位：独立期派工与协调调用的提醒带有效任务 taskId；同任务新提交使旧提醒消失', () => {
  const old = dispatch('old')
  const items = attentionItems(snapshot({ dispatches: [old], executions: [exec('old')] }), NOW)
  assert.deepEqual(items.map(i => [i.code, i.taskId]), [['member_done_no_suggestion', 'T']])
  const later = dispatch('new', { room_id: 'r_main', task_id: 'T', created_at: t(10), submitted_at: t(11), state: 'submitted', settled_at: undefined })
  assert.equal(attentionItems(snapshot({ dispatches: [old, later], executions: [exec('old')] }), NOW).some(i => i.sourceKey === 'done:old'), false)

  const call: CoordinatorCall = {
    id: 'cc', room_id: 'r_conv', trigger: 'user_asked', initiated_by: 'user', carrier_combo_ref: 'dsh-native/d/m/', collab_meta_snapshot_id: 'cms',
    suggestion_ids: [], input_fields: [], outcome: 'no_next_step', created_at: t(4),
  }
  const callItems = attentionItems(snapshot({ coordinatorCalls: [call] }), NOW)
  assert.deepEqual(callItems.map(i => [i.code, i.taskId]), [['coordinator_nothing_next', 'T']])
  assert.equal(attentionItems(snapshot({ coordinatorCalls: [call], dispatches: [later] }), NOW).some(i => i.code === 'coordinator_nothing_next'), false, '同任务另一 Room 的新提交推进了它')
})

test('#2 先手推荐：独立期推荐的「下一条消息」按有效任务找（同任务另一 Room 的用户消息算数）', () => {
  const parent = dispatch('p', { mode: 'implement' })
  const rec = dispatch('rec', { origin: 'member_recommended', parent_dispatch_id: 'p', recommendation_outcome: 'accepted_as_is', created_at: t(30), mode: 'implement' } as Partial<Dispatch>)
  const input = {
    rooms: [{ room_id: 'r_conv', task_id: 'T' }, { room_id: 'r_main', task_id: 'T' }],
    participants: [{ participant_id: 'u', room_id: 'r_main', kind: 'user' }],
    messages: [{ message_id: 'm', room_id: 'r_main', author_participant_id: 'u', created_at: t(20) }],
    dispatches: [parent, rec],
  }
  assert.deepEqual(firstMoverRate(input), { numerator: 0, denominator: 1, rate: 0 }, '推荐晚于同任务里的下一条用户消息，不算先手')
})
