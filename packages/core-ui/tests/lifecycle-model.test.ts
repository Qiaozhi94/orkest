/**
 * F011 T026–T028（`FR-005`–`FR-011`、`UX-003`–`UX-006`；基线 `f011-room-switch-*`、`f011-goal-edit-revision`、`f011-archive-filter`、
 * `f011-task-menus-no-delete`）——任务面一侧的纯模型：会话切换条、任务头 `•••` 菜单、改目标校验与版本、只读输入框、行菜单「归档…」、
 * 任务列表「已归档」开关。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { composerLockOf, goalEditErrorOf, revisionText, roomSwitchOf, taskMenuOf } from '../src/client/views/task/lifecycle-model.ts'
import { rowMenuOf } from '../src/client/views/task/row-menu-model.ts'
import { taskRailModel } from '../src/client/views/rail/task-rail-model.ts'

const AT = '2026-10-12T10:00:00.000Z'
const room = (id: string, state: 'active' | 'ended' = 'active', over: Record<string, unknown> = {}) => ({ roomId: id, title: id, state, createdAt: AT, ...over })
const view = (over: Record<string, unknown> = {}) => ({
  room: { room_id: 'R1', task_id: 'T', title: 'R1', state: 'active', created_at: AT },
  taskRooms: [room('R1')], taskLifecycle: { lifecycle: 'open', goalRevision: 1 }, ...over,
}) as never

test('会话切换条：单会话只给「＋ 新会话」；多会话逐个列出活跃 / 已结束，当前的高亮；已结束的不给「结束会话」', () => {
  const single = roomSwitchOf(view(), 'R1', false)
  assert.deepEqual([single.chips, single.newRoom.disabled], [[], false])
  const multi = roomSwitchOf(view({ taskRooms: [room('R1'), room('R2', 'ended', { endReason: 'user' })] }), 'R2', false)
  assert.deepEqual(multi.chips.map(c => [c.roomId, c.stateText, c.active, c.endable]), [['R1', '活跃', false, true], ['R2', '已结束', true, false]])
})

test('会话切换条：任务已关闭 / 已归档 / 正在关闭时「＋ 新会话」与「结束会话…」置灰并写明；草稿进行中不能再开', () => {
  const closed = roomSwitchOf(view({ taskRooms: [room('R1', 'ended', { endReason: 'task_lifecycle' }), room('R2', 'ended')], taskLifecycle: { lifecycle: 'closed', goalRevision: 1 } }), 'R1', false)
  assert.deepEqual([closed.newRoom.disabled, closed.newRoom.why], [true, '任务已关闭'])
  const archived = roomSwitchOf(view({ taskRooms: [room('R1'), room('R2')], taskLifecycle: { lifecycle: 'archived', goalRevision: 1 } }), 'R1', false)
  assert.deepEqual([archived.newRoom.why, archived.chips[0]?.endDisabledReason], ['任务已归档', '任务不在进行中：会话随任务处理'])
  const closing = roomSwitchOf(view({ taskRooms: [room('R1'), room('R2')], closing: { action: 'close' } }), 'R1', false)
  assert.deepEqual([closing.newRoom.disabled, closing.newRoom.why], [true, '正在关闭…'])
  assert.equal(roomSwitchOf(view(), 'R1', true).newRoom.disabled, true, '草稿还没发出前不再开一个')
})

test('任务头菜单：改目标 + 关闭任务… / 重新打开 + 归档… / 恢复（回到…）；正在关闭时置灰；没有删除', () => {
  assert.deepEqual(taskMenuOf({ lifecycle: 'open', goalRevision: 1 }, false).map(e => [e.id, e.label, e.disabled]), [['goal', '改目标', false], ['close', '关闭任务…', false], ['archive', '归档…', false]])
  assert.deepEqual(taskMenuOf({ lifecycle: 'closed', goalRevision: 1 }, false).map(e => [e.id, e.label]), [['goal', '改目标'], ['reopen', '重新打开'], ['archive', '归档…']])
  assert.deepEqual(taskMenuOf({ lifecycle: 'archived', archivedFrom: 'closed', goalRevision: 1 }, false).map(e => [e.id, e.label]), [['goal', '改目标'], ['restore', '恢复（回到已关闭）']])
  assert.deepEqual(taskMenuOf({ lifecycle: 'open', goalRevision: 1 }, true).map(e => e.disabled), [true, true, true])
  assert.equal(taskMenuOf({ lifecycle: 'open', goalRevision: 1 }, false).some(e => e.label.includes('删除')), false)
})

test('改目标：空目标「目标不能为空」；版本写「第 N 版」', () => {
  assert.equal(goalEditErrorOf('  \n '), '目标不能为空')
  assert.equal(goalEditErrorOf('写清楚的目标'), undefined)
  assert.equal(revisionText(3), '第 3 版')
})

test('只读输入框：正在关闭 > 任务已关闭 / 已归档 > 会话已结束；可写时没有锁', () => {
  assert.equal(composerLockOf(view()), undefined)
  assert.deepEqual(composerLockOf(view({ closing: { action: 'close' } })), { code: 'closing', text: '正在关闭…' })
  assert.deepEqual(composerLockOf(view({ closing: { action: 'end_room' } })), { code: 'closing', text: '正在结束会话…' })
  const closedRoom = { room_id: 'R1', task_id: 'T', title: 'R1', state: 'ended', end_reason: 'task_lifecycle', created_at: AT }
  assert.deepEqual(composerLockOf(view({ room: closedRoom, taskLifecycle: { lifecycle: 'closed', goalRevision: 1 } })), { code: 'task_closed', text: '任务已关闭：重新打开后可继续' })
  assert.deepEqual(composerLockOf(view({ room: closedRoom, taskLifecycle: { lifecycle: 'archived', goalRevision: 1 } })), { code: 'task_archived', text: '任务已归档：恢复后可继续' })
  assert.deepEqual(composerLockOf(view({ room: { ...closedRoom, end_reason: 'user' } })), { code: 'room_ended', text: '会话已结束' })
  assert.deepEqual(composerLockOf(view({ room: { ...closedRoom, task_id: undefined, end_reason: 'user' }, taskLifecycle: undefined, taskRooms: [] })), { code: 'room_ended', text: '会话已结束' })
})

const row = (id: string, lifecycle: 'open' | 'closed' | 'archived') => ({ taskId: id, title: id, status: 'not_dispatched', lifecycle, needsAttention: false, lastActivityAt: AT, pinned: false, starred: false }) as never

test('任务行菜单「归档…」开放（已归档的给「恢复」）；删除维持原样（置灰）', () => {
  const open = rowMenuOf(row('a', 'open'))
  const archive = open.find(e => e.id === 'archive')
  assert.deepEqual([archive?.label, archive?.disabledReason], ['归档…', undefined])
  assert.ok(open.find(e => e.id === 'delete')?.disabledReason !== undefined)
  assert.equal(rowMenuOf(row('b', 'archived')).find(e => e.id === 'archive')?.label, '恢复')
})

test('任务列表「已归档」视图：正常视图不含已归档任务；归档视图只含已归档（行上带已归档标记由视图负责）', () => {
  const rows = [row('a', 'open'), row('b', 'archived'), row('c', 'closed')]
  const visible = (archived: boolean) => taskRailModel(rows, { sort: 'updated', archived }).sections.flatMap(s => s.rows.map(r => r.taskId)).sort()
  assert.deepEqual(visible(false), ['a', 'c'])
  assert.deepEqual(visible(true), ['b'])
})
