/**
 * F038 T011（`FR-002` / `FR-004` / `AC-002` / `AC-004`；design §2 / §8）—— 任务面左栏纯模型：
 * 「置顶 / 任务」两节（置顶是唯一标记、无「收藏」），两种排序，归档过滤与计数空态。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { taskListingModel, taskRailModel } from '../src/client/views/rail/task-rail-model.ts'
import type { TaskListRow } from '@qiaozhi/orkest-core-service/types'

const row = (taskId: string, over: Partial<TaskListRow> = {}): TaskListRow => ({
  taskId, title: taskId, status: 'running', needsAttention: false, lastActivityAt: '2026-01-01', pinned: false, starred: false, lifecycle: 'open', attentionCount: 0, createdAt: '2026-01-01', goal: '', ...over,
})

test('分节：置顶在前、其余在「任务」；两种排序各自生效', () => {
  const rows = [
    row('a', { pinned: true, lastActivityAt: '2026-01-01', createdAt: '2026-01-05' }),
    row('b', { pinned: false, lastActivityAt: '2026-01-03', createdAt: '2026-01-01' }),
    row('c', { pinned: true, lastActivityAt: '2026-01-02', createdAt: '2026-01-02' }),
    row('d', { pinned: false, lastActivityAt: '2026-01-04', createdAt: '2026-01-03' }),
  ]
  const byUpdated = taskRailModel(rows, { sort: 'updated', archived: false })
  assert.deepEqual(byUpdated.sections.map(s => s.key), ['pinned', 'tasks'])
  assert.deepEqual(byUpdated.sections[0]!.rows.map(r => r.taskId), ['c', 'a'], '置顶按更新时间倒序')
  assert.deepEqual(byUpdated.sections[1]!.rows.map(r => r.taskId), ['d', 'b'])
  const byCreated = taskRailModel(rows, { sort: 'created', archived: false })
  assert.deepEqual(byCreated.sections[0]!.rows.map(r => r.taskId), ['a', 'c'], '置顶按创建时间倒序')
  assert.deepEqual(byCreated.sections[1]!.rows.map(r => r.taskId), ['d', 'b'])
})

test('归档过滤：正常视图不含归档；归档视图只含归档、带标题计数与空态', () => {
  const rows = [row('a'), row('b', { lifecycle: 'archived' })]
  const normal = taskRailModel(rows, { sort: 'updated', archived: false })
  assert.deepEqual(normal.sections.flatMap(s => s.rows.map(r => r.taskId)), ['a'])
  assert.equal(normal.archiveHeader, undefined)
  const archive = taskRailModel(rows, { sort: 'updated', archived: true })
  assert.deepEqual(archive.sections.flatMap(s => s.rows.map(r => r.taskId)), ['b'])
  assert.match(archive.archiveHeader ?? '', /归档任务 · 1/u)
  assert.equal(taskRailModel([row('a')], { sort: 'updated', archived: true }).sections[0]!.empty, '暂无归档任务')
})

test('空节给空态；模型不看 starred（收藏已下线）', () => {
  const m = taskRailModel([row('a', { starred: true }), row('b')], { sort: 'updated', archived: false })
  assert.deepEqual(m.sections.flatMap(s => s.rows.map(r => r.taskId)).sort(), ['a', 'b'])
  assert.equal(m.sections[0]!.empty, '暂无置顶任务')
})

test('F056 任务列表按原稿省略空节，置顶的已关闭任务只出现一次，项目与归档可切换', () => {
  const rows = [
    row('a', { lifecycle: 'closed', pinned: true }), row('b', { lifecycle: 'closed' }),
    row('c', { projectId: 'p' }), row('d', { lifecycle: 'archived' }),
  ]
  const named = taskListingModel([row('a', { title: '乙' }), row('b', { title: '甲' })], { sort: 'name', archived: false, byProject: false })
  assert.deepEqual(named.sections[0]?.rows.map(r => r.title), ['甲', '乙'])
  const model = (byProject = false, archived = false) => taskListingModel(rows, { sort: 'updated', archived, byProject })
  assert.deepEqual(model().sections.map(s => [s.title, ...s.rows.map(r => r.taskId)]), [['置顶', 'a'], ['最近', 'c'], ['已关闭', 'b']])
  assert.ok(model(true).sections.some(s => s.key === 'project:p'))
  assert.deepEqual(model(false, true).sections.flatMap(s => s.rows.map(r => r.taskId)), ['d'])
  assert.deepEqual(taskListingModel([], { sort: 'updated', archived: false, byProject: false }).sections, [])
})
