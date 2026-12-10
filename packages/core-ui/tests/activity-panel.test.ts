/**
 * F009 T022 / FR-007 / AC-010 — 活动副栏：主 Room 的活动事实按时间倒序，每条一句话 + 时刻；同一时刻沿用投影的生命周期次序（只反转）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { activityOf } from '../src/client/views/task/activity-model.ts'

const T = (m: number) => `2026-09-26T08:${String(m).padStart(2, '0')}:00.000Z`
const view = {
  dispatches: [{ dispatch_id: 'D1', combo_snapshot: { combo_label: 'Codex · gpt-5-codex medium' } }],
  timeline: [
    { sourceKey: 'msg:M1', kind: 'message', at: T(1), missing: [] },
    { sourceKey: 'dispatch:D1:submitted', kind: 'dispatch', at: T(2), missing: [] },
    // 投影（roomTimeline）的升序：同一时刻派工终态（ORDER 3）先于执行事实（ORDER 4）
    { sourceKey: 'dispatch:D1:settled', kind: 'dispatch', at: T(5), missing: [] },
    { sourceKey: 'exec:E1:completed', kind: 'execution', at: T(5), missing: [] },
  ],
} as never

test('按时间倒序；每条带时刻与一句话', () => {
  const lines = activityOf(view)
  assert.deepEqual(lines.map(l => l.at), [T(5), T(5), T(2), T(1)])
  assert.deepEqual(lines.map(l => l.text), ['执行 · 已完成', 'Codex · gpt-5-codex medium 派工完成', 'Codex · gpt-5-codex medium 已指派', '发出消息'])
})

test('同一时刻沿用投影次序的反转（消息与它触发的派工同刻时，消息在下）；空时间线 → 空列表', () => {
  const sameInstant = { dispatches: [], timeline: [{ sourceKey: 'msg:M1', kind: 'message', at: T(1), missing: [] }, { sourceKey: 'dispatch:D1:pending_start', kind: 'dispatch', at: T(1), missing: [] }] } as never
  assert.deepEqual(activityOf(sameInstant).map(l => l.key), ['dispatch:D1:pending_start', 'msg:M1'])
  assert.deepEqual(activityOf({ dispatches: [], timeline: [] } as never), [])
})
