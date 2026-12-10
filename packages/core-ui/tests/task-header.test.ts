/**
 * F009 T014 / FR-008 / AC-008 — 任务头模型：编号只在 `key` 存在时出现；标题、生命周期与列表状态、创建时间；
 * 不出现项目与标签（归 F012 / F013）。创建时间取主 Room 的 `created_at`（与 Task 同一时刻写入，F003 createTask）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { taskHeaderOf, headerStatusTextOf } from '../src/client/views/task/task-header-model.ts'

const row = (over: Record<string, unknown> = {}) => ({
  taskId: 't-1', roomId: 'r-1', title: '补全 README', status: 'running', needsAttention: false, lastActivityAt: '2026-09-26T08:00:00.000Z',
  attentionCount: 0, pinned: false, starred: false, lifecycle: 'open', ...over,
}) as never
const room = { room_id: 'r-1', title: 'x', state: 'active', created_at: '2026-09-20T12:02:00.000Z' } as never

test('key 为空：没有编号位；标题 / 状态 / 生命周期照常', () => {
  const h = taskHeaderOf(row(), room)
  assert.equal('key' in h, false)
  assert.deepEqual([h.title, h.status, h.lifecycle], ['补全 README', '执行中', '进行中'])
  assert.match(h.createdText ?? '', /^创建 \d{2}-\d{2} \d{2}:\d{2}:\d{2}$/u, '带秒（BUG-20260927004）')
})

test('key 存在：编号原样；关闭 / 归档的生命周期文案', () => {
  assert.equal(taskHeaderOf(row({ key: 'ATL-12' }), room).key, 'ATL-12')
  assert.equal(taskHeaderOf(row({ lifecycle: 'closed' }), room).lifecycle, '已关闭')
  assert.equal(taskHeaderOf(row({ lifecycle: 'archived' }), room).lifecycle, '已归档')
})

test('Room 还没读到：不渲染创建时间，不编造', () => {
  assert.equal('createdText' in taskHeaderOf(row(), undefined), false)
})

test('模型不含项目与标签字段', () => {
  const keys = Object.keys(taskHeaderOf(row({ key: 'ATL-1' }), room)).sort()
  assert.deepEqual(keys, ['createdText', 'key', 'lifecycle', 'status', 'title'])
})

test('BUG-20261017017：进行中只写执行状态；关闭 / 归档时生命周期在前', () => {
  assert.equal(headerStatusTextOf({ lifecycle: '进行中', status: '已完成' }), '已完成')
  assert.equal(headerStatusTextOf({ lifecycle: '已关闭', status: '已完成' }), '已关闭 · 已完成')
})
