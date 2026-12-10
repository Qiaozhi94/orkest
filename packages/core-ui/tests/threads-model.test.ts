/**
 * F011 T022（FR-002 / FR-011，UX-001 / UX-002，AC-016）——会话面「独立 / 任务」两类的纯模型：分类、计数、行文案、搜索、已归档任务的筛选、
 * 排序，以及三态（加载 / 空 / 错误）与空态文案不含布局契约禁用词。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { roomRowsOf, roomCountsOf, ROOM_LIST_COPY } from '../src/client/views/threads/threads-model.ts'
import type { RoomListRowLike } from '../src/client/views/threads/threads-model.ts'

const NOW = Date.parse('2026-10-12T12:00:00Z')
const r = (over: Partial<RoomListRowLike> & { roomId: string }): RoomListRowLike => ({
  title: `会话 ${over.roomId}`, state: 'active', createdAt: '2026-10-12T10:00:00Z', lastActivityAt: '2026-10-12T11:00:00Z', ...over,
})

const rows: readonly RoomListRowLike[] = [
  r({ roomId: 'solo1', lastCombo: { comboRef: 'codex//gpt-5.6/high', label: 'gpt-5.6 · high' }, lastActivityAt: '2026-10-12T11:50:00Z' }),
  r({ roomId: 'solo2', lastActivityAt: '2026-10-09T12:00:00Z' }),
  r({ roomId: 'solo3', state: 'ended', lastActivityAt: '2026-10-12T11:00:00Z' }),
  r({ roomId: 'task1', taskId: 't1', taskTitle: '重启认领', taskLifecycle: 'open', lastCombo: { comboRef: 'claude-code//opus', label: 'opus-5.5' }, lastActivityAt: '2026-10-12T11:55:00Z' }),
  r({ roomId: 'task2', taskId: 't2', taskTitle: '旧任务', taskLifecycle: 'archived' }),
  r({ roomId: 'task3', taskId: 't3', taskTitle: '已关', taskLifecycle: 'closed', state: 'ended' }),
]

test('独立 = 无任务的 Room；任务 = 有任务的 Room；按最近活动降序；已归档任务默认不列', () => {
  assert.deepEqual(roomRowsOf(rows, 'solo', { now: NOW }).map(x => x.roomId), ['solo1', 'solo3', 'solo2'])
  assert.deepEqual(roomRowsOf(rows, 'task', { now: NOW }).map(x => x.roomId), ['task1', 'task3'])
  // 打开「已归档」= 把已归档任务的会话加回列表、带标记（基线 f011-archive-filter）
  assert.deepEqual(roomRowsOf(rows, 'task', { now: NOW, archived: true }).map(x => x.roomId), ['task1', 'task2', 'task3'])
  assert.equal(roomRowsOf(rows, 'task', { now: NOW, archived: true }).find(x => x.roomId === 'task2')?.stateLabel, '任务已归档')
})

test('行文案：派过工写最近执行组合，没派过写「还没派给任何执行组合」；任务行带所属任务；已结束写状态', () => {
  const [solo1] = roomRowsOf(rows, 'solo', { now: NOW })
  assert.match(solo1?.subtitle ?? '', /^gpt-5\.6 · high · /)
  const solo2 = roomRowsOf(rows, 'solo', { now: NOW }).find(x => x.roomId === 'solo2')
  assert.match(solo2?.subtitle ?? '', /^还没派给任何执行组合 · /)
  const solo3 = roomRowsOf(rows, 'solo', { now: NOW }).find(x => x.roomId === 'solo3')
  assert.equal(solo3?.stateLabel, '已结束')
  const task1 = roomRowsOf(rows, 'task', { now: NOW })[0]
  assert.equal(task1?.taskLabel, '重启认领')
  const task3 = roomRowsOf(rows, 'task', { now: NOW }).find(x => x.roomId === 'task3')
  assert.equal(task3?.stateLabel, '已结束 · 任务已关闭')
})

test('搜索：标题或所属任务包含即命中', () => {
  assert.deepEqual(roomRowsOf(rows, 'task', { now: NOW, query: '重启' }).map(x => x.roomId), ['task1'])
  assert.deepEqual(roomRowsOf(rows, 'solo', { now: NOW, query: 'solo2' }).map(x => x.roomId), ['solo2'])
})

test('计数：独立与任务各自的可见数（任务不含已归档）', () => {
  assert.deepEqual(roomCountsOf(rows), { solo: 3, task: 2 })
})

test('空态 / 加载 / 错误文案不含布局契约禁用词（工作区 / 暂无会话 / Workspaces / No sessions）', () => {
  for (const text of Object.values(ROOM_LIST_COPY)) assert.doesNotMatch(text, /工作区|暂无会话|Workspaces|No sessions/)
})

test('BUG-20261012008：已归档的会话（独立或任务）默认不列、不计数；打开「已归档」加回并标「已归档」', () => {
  const withArchived: readonly RoomListRowLike[] = [
    ...rows,
    r({ roomId: 'solo4', state: 'ended', archivedAt: '2026-10-12T11:30:00Z' }),
    r({ roomId: 'task4', taskId: 't1', taskTitle: '重启认领', taskLifecycle: 'open', state: 'ended', archivedAt: '2026-10-12T11:30:00Z' }),
  ]
  assert.deepEqual(roomRowsOf(withArchived, 'solo', { now: NOW }).map(x => x.roomId), ['solo1', 'solo3', 'solo2'])
  assert.deepEqual(roomRowsOf(withArchived, 'task', { now: NOW }).map(x => x.roomId), ['task1', 'task3'])
  const solo = roomRowsOf(withArchived, 'solo', { now: NOW, archived: true })
  assert.deepEqual(solo.map(x => x.roomId), ['solo1', 'solo3', 'solo4', 'solo2'], '独立类也受「已归档」筛选')
  assert.equal(solo.find(x => x.roomId === 'solo4')?.stateLabel, '已结束 · 已归档')
  assert.equal(solo.find(x => x.roomId === 'solo4')?.archived, true)
  assert.equal(solo.find(x => x.roomId === 'solo3')?.archived, false)
  assert.ok(roomRowsOf(withArchived, 'task', { now: NOW, archived: true }).some(x => x.roomId === 'task4'))
  assert.deepEqual(roomCountsOf(withArchived), { solo: 3, task: 2 }, '计数不含已归档会话')
})
