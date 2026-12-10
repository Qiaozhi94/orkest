/**
 * F012 T020（`FR-009`、`AC-009`）—— 按项目分节：两处左栏共用一个函数，各测一遍接入。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { PROJECT_SECTION_COPY, projectSectionsOf } from '../src/client/views/rail/project-sections.ts'
import { taskRailModel } from '../src/client/views/rail/task-rail-model.ts'
import { threadRailModel } from '../src/client/views/rail/thread-rail-model.ts'

const task = (taskId: string, at: string, over: Record<string, unknown> = {}) => ({
  taskId, roomId: `r-${taskId}`, title: taskId, status: 'running', needsAttention: false, lastActivityAt: at, createdAt: at, attentionCount: 0, pinned: false, starred: false, lifecycle: 'open', ...over,
}) as never
const room = (roomId: string, at: string, over: Record<string, unknown> = {}) => ({
  roomId, title: roomId, taskId: `t-${roomId}`, taskTitle: 'x', taskLifecycle: 'open', lastActivityAt: at, createdAt: at, pinned: false, ...over,
}) as never
const inProject = (id: string, title?: string) => ({ projectId: id, ...(title === undefined ? {} : { projectTitle: title }) })
const VIEW = { sort: 'updated', archived: false } as never

test('分节按节内最近活动倒序；没有项目的行留在 rest；行序不动', () => {
  const rows = [
    { id: 'a', projectId: 'p1', projectTitle: '一', lastActivityAt: '2026-01-01' },
    { id: 'b', projectId: 'p2', projectTitle: '二', lastActivityAt: '2026-03-01' },
    { id: 'c', lastActivityAt: '2026-04-01' },
    { id: 'd', projectId: 'p1', projectTitle: '一', lastActivityAt: '2026-02-01' },
  ]
  const { sections, rest } = projectSectionsOf(rows)
  assert.deepEqual(sections.map(s => [s.projectId, s.title, s.rows.map(r => r.id)]), [['p2', '二', ['b']], ['p1', '一', ['a', 'd']]])
  assert.deepEqual(rest.map(r => r.id), ['c'])
})

test('项目标题读不到：任务不藏起来，写「未知项目」', () => {
  const { sections } = projectSectionsOf([{ projectId: 'gone', lastActivityAt: '2026-01-01' }])
  assert.equal(sections[0]?.title, PROJECT_SECTION_COPY.unknownProject)
})

test('任务左栏：没有项目时与现状相同（「置顶」「任务」），不出现「未归属项目」', () => {
  const model = taskRailModel([task('t1', '2026-01-01')], VIEW)
  assert.deepEqual(model.sections.map(s => [s.key, s.title]), [['pinned', '置顶'], ['tasks', '任务']])
})

test('任务左栏：置顶 → 项目分节 → 未归属项目；置顶的不重复进分节', () => {
  const model = taskRailModel([
    task('old', '2026-01-01', inProject('p1', '一')),
    task('new', '2026-03-01', inProject('p2', '二')),
    task('free', '2026-02-01'),
    task('top', '2026-04-01', { pinned: true, ...inProject('p1', '一') }),
  ], VIEW)
  assert.deepEqual(model.sections.map(s => [s.key, s.title, s.rows.map(r => r.taskId)]), [
    ['pinned', '置顶', ['top']],
    ['project:p2', '二', ['new']],
    ['project:p1', '一', ['old']],
    ['tasks', PROJECT_SECTION_COPY.unassigned, ['free']],
  ])
})

test('任务左栏：全部任务都有项目时不出空的「未归属项目」', () => {
  const model = taskRailModel([task('a', '2026-01-01', inProject('p1', '一'))], VIEW)
  assert.deepEqual(model.sections.map(s => s.key), ['pinned', 'project:p1'])
})

test('任务左栏：归档视图不分节', () => {
  const model = taskRailModel([task('a', '2026-01-01', { lifecycle: 'archived', ...inProject('p1', '一') })], { sort: 'updated', archived: true } as never)
  assert.deepEqual(model.sections.map(s => s.key), ['tasks'])
})

test('任务左栏：排序只影响分节内顺序', () => {
  const rows = [
    task('late-created', '2026-01-01', { createdAt: '2026-05-01', ...inProject('p1', '一') }),
    task('recent', '2026-03-01', { createdAt: '2026-02-01', ...inProject('p1', '一') }),
  ]
  const of = (sort: string) => taskRailModel(rows, { sort, archived: false } as never).sections.find(s => s.key === 'project:p1')?.rows.map(r => r.taskId)
  assert.deepEqual(of('updated'), ['recent', 'late-created'])
  assert.deepEqual(of('created'), ['late-created', 'recent'])
})

const threadInput = (rooms: readonly never[], category: 'task' | 'solo' = 'task') => ({
  rooms, list: undefined, workspaces: undefined, member: { state: 'known', ids: new Set<string>() }, category, view: { sort: 'updated', archived: false },
}) as never

test('会话面「任务」档：没有项目时与现状相同', () => {
  const model = threadRailModel(threadInput([room('r1', '2026-01-01')]))
  assert.deepEqual(model.sections.map(s => s.key), ['pinned', 'sessions'])
})

test('会话面「任务」档：置顶 → 项目分节 → 未归属项目', () => {
  const model = threadRailModel(threadInput([
    room('r1', '2026-01-01', inProject('p1', '一')),
    room('r2', '2026-03-01', inProject('p2', '二')),
    room('r3', '2026-02-01'),
  ]))
  assert.deepEqual(model.sections.map(s => [s.key, s.title, s.rows.map(r => r.key)]), [
    ['pinned', '置顶', []],
    ['project:p2', '二', ['r2']],
    ['project:p1', '一', ['r1']],
    ['sessions', PROJECT_SECTION_COPY.unassigned, ['r3']],
  ])
})
