/**
 * F011-CODE-006（TR-002，AC-007）——生命周期事件进 Room 时间线：按事件时刻与消息交错成系统行；文案写明动作与必要细节。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { lifecycleTextOf, timelineOf } from '../src/client/timeline-model.ts'

const view = (events: unknown[]) => ({
  room: null, participants: [{ participant_id: 'u', kind: 'user' }], dispatches: [], executions: [], timeline: [], attention: [], coordinatorCalls: [],
  messages: [
    { message_id: 'm1', seq: 1, author_participant_id: 'u', body: '一', created_at: '2026-10-12T01:00:00.000Z' },
    { message_id: 'm2', seq: 2, author_participant_id: 'u', body: '二', created_at: '2026-10-12T03:00:00.000Z' },
  ],
  lifecycleEvents: events,
}) as never

test('事件按时刻插在其后第一条消息之前；晚于全部消息的排末尾；同刻按 event_id 稳定', () => {
  const entries = timelineOf(view([
    { event_id: 'e2', kind: 'task_closed', task_id: 't', actor: 'user', at: '2026-10-12T04:00:00.000Z', detail: { stopped: ['d1'], voided: [] } },
    { event_id: 'e1', kind: 'goal_changed', task_id: 't', actor: 'user', at: '2026-10-12T02:00:00.000Z', detail: { from: 1, to: 2 } },
  ]))
  assert.deepEqual(entries.map(e => (e.kind === 'message' ? e.message.message_id : e.kind === 'lifecycle' ? e.event.event_id : e.kind)), ['m1', 'e1', 'm2', 'e2'])
})

test('系统行文案：改目标写版本、关闭写停下的成员数、会话随任务结束 / 恢复、转成任务', () => {
  assert.equal(lifecycleTextOf({ kind: 'goal_changed', detail: { from: 1, to: 2 } } as never), '目标已修改（第 2 版）')
  assert.equal(lifecycleTextOf({ kind: 'task_closed', detail: { stopped: ['a', 'b'], voided: ['c'] } } as never), '任务已关闭 · 停下 2 个成员 · 作废 1 条推荐')
  assert.equal(lifecycleTextOf({ kind: 'task_reopened', detail: {} } as never), '任务已重新打开')
  assert.equal(lifecycleTextOf({ kind: 'task_archived', detail: {} } as never), '任务已归档')
  assert.equal(lifecycleTextOf({ kind: 'task_restored', detail: { lifecycle: 'closed' } } as never), '任务已恢复（已关闭）')
  assert.equal(lifecycleTextOf({ kind: 'room_ended', detail: { reason: 'task_lifecycle' } } as never), '会话随任务结束')
  assert.equal(lifecycleTextOf({ kind: 'room_ended', detail: { reason: 'user' } } as never), '会话已结束')
  assert.equal(lifecycleTextOf({ kind: 'room_reopened', detail: {} } as never), '会话随任务恢复')
  assert.equal(lifecycleTextOf({ kind: 'room_linked', detail: { task_id: 't' } } as never), '已转成任务')
})

test('F011-CODE-006（Round 2）：消息之间的生命周期事件、验收结论与无来源派工按时刻合并，不按类别分批', () => {
  const at = (h: number): string => `2026-10-12T0${String(h)}:00:00.000Z`
  const d = (id: string, h: number, source?: string) => ({ dispatch_id: id, room_id: 'r', participant_id: 'p', origin: source === undefined ? 'coordinator' : 'user', state: 'settled', created_at: at(h), ...(source === undefined ? {} : { source_message_id: source }) })
  const entries = timelineOf({
    room: null, participants: [{ participant_id: 'u', kind: 'user' }], executions: [], timeline: [], attention: [], coordinatorCalls: [],
    messages: [
      { message_id: 'm1', seq: 1, author_participant_id: 'u', body: '一', created_at: at(1) },
      { message_id: 'm2', seq: 2, author_participant_id: 'u', body: '二', created_at: at(8) },
    ],
    dispatches: [d('dm1', 1, 'm1'), d('d1', 2), d('d2', 4), d('d3', 9)],
    acceptanceReports: [{ id: 'a1', reported_at: at(5) }],
    lifecycleEvents: [
      { event_id: 'e1', kind: 'goal_changed', task_id: 't', actor: 'user', at: at(3), detail: { from: 1, to: 2 } },
      { event_id: 'e2', kind: 'task_closed', task_id: 't', actor: 'user', at: at(9), detail: {} },
    ],
  } as never)
  const id = (e: (typeof entries)[number]): string => (e.kind === 'message' ? e.message.message_id : e.kind === 'lifecycle' ? e.event.event_id : e.kind === 'dispatch' ? e.dispatch.dispatch_id : e.report.id)
  assert.deepEqual(entries.map(id), ['m1', 'dm1', 'd1', 'e1', 'd2', 'a1', 'm2', 'd3', 'e2'])
})
