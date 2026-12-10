/**
 * F016 T011（`UX-005`, `AC-004`, `AC-016`）——Room 时间线的验收结论事件行：来自 RoomView 的验收结论上报（Core 的
 * `acceptance_reports`），按上报时刻插在时间线里（排在其后第一条消息之前），不产生消息气泡；独立 Room 没有。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { timelineOf } from '../src/client/timeline-model.ts'

const t = (ms: number): string => new Date(Date.UTC(2026, 9, 9, 0, 0, 0) + ms).toISOString()
const message = (id: string, seq: number, ms: number) => ({ message_id: id, room_id: 'R', seq, author_participant_id: 'U', body: id, mentions: [], body_digest: '', created_at: t(ms) }) as never
const report = (id: string, verdict: 'accepted' | 'rejected', ms: number) => ({ id, task_id: 'T', verdict, covered_dispatch_ids: [], source_acceptance_id: id, owner_capability: 'evidence', reported_at: t(ms), note: '说明' })

function view(reports: readonly unknown[] | undefined) {
  return {
    room: null, participants: [{ participant_id: 'U', room_id: 'R', kind: 'user', state: 'active', joined_at: t(0) }],
    messages: [message('m1', 1, 1000), message('m2', 2, 3000)], dispatches: [], executions: [], timeline: [],
    ...(reports === undefined ? {} : { acceptanceReports: reports }),
  } as never
}

const keys = (v: never) => timelineOf(v).map(e => (e.kind === 'message' ? `M:${e.message.message_id}` : e.kind === 'acceptance' ? `A:${e.report.verdict}` : e.kind === 'lifecycle' ? `L:${e.event.event_id}` : `D:${e.dispatch.dispatch_id}`))

test('验收结论按上报时刻插在其后第一条消息之前；晚于全部消息的排末尾', () => {
  assert.deepEqual(keys(view([report('a1', 'rejected', 2000), report('a2', 'accepted', 9000)])), ['M:m1', 'A:rejected', 'M:m2', 'A:accepted'])
})

test('F016-CODE-029：重报的结论按插件侧决定时刻排（reported_at 晚于决定时刻）', () => {
  // a1 先决定（1500）、上报失败后在 9500 才重报；a2 在 2500 决定并上报。
  const late = { ...report('a1', 'rejected', 9500), decided_at: t(1500) }
  assert.deepEqual(keys(view([report('a2', 'accepted', 2500), late])), ['M:m1', 'A:rejected', 'A:accepted', 'M:m2'])
})

test('没有上报（旧版本 RoomView / 独立 Room）：时间线不变', () => {
  assert.deepEqual(keys(view(undefined)), ['M:m1', 'M:m2'])
})
