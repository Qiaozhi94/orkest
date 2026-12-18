/**
 * F038 T022（`FR-006` / `AC-006`；design §8）—— 全局搜索纯模型：任务标题 / 目标、会话标题；标题命中优先；上限 50；
 * 不含已归档；成员会话由调用方在传入前剔除（模型只收可打开的原生会话）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { taskList } from '@qiaozhi/orkest-core-domain'
import type { Room, Task } from '@qiaozhi/orkest-core-domain'
import type { RoomListRow, TaskListRow } from '@qiaozhi/orkest-core-service/types'

import { roomListOf } from '../../core-service/src/room-list.ts'
import { SEARCH_LIMIT, SEARCH_STATUS_COPY, pendingSelectOf, searchAll, searchStatusOf, snippetOf } from '../src/client/views/command-search-model.ts'
import { nativeSearchRowsOf } from '../src/client/views/threads/native-model.ts'
import type { NativeSessionList } from '../src/client/views/threads/native-model.ts'

const task = (taskId: string, over: Record<string, unknown> = {}) => ({ taskId, title: taskId, goal: '', lifecycle: 'open', lastActivityAt: '2026-01-01T00:00:00.000Z', ...over })
const room = (roomId: string, over: Record<string, unknown> = {}) => ({ roomId, title: roomId, lastActivityAt: '2026-01-01T00:00:00.000Z', ...over })

test('空查询返回空', () => {
  assert.deepEqual(searchAll({ tasks: [task('a')], rooms: [], native: [], query: '   ' }), [])
})

test('匹配任务标题与目标、会话标题；标明类型', () => {
  const tasks = [task('t1', { title: '修 README', goal: '把安装段补全' }), task('t2', { title: '别的', goal: 'README 里的命令要能跑' })]
  const rooms = [room('r1', { title: 'README 讨论' })]
  const out = searchAll({ tasks, rooms, native: [], query: 'README' })
  assert.deepEqual(out.map(r => r.id).sort(), ['r1', 't1', 't2'])
  assert.equal(out.find(r => r.id === 't1')?.matched, 'title')
  assert.equal(out.find(r => r.id === 't2')?.matched, 'goal')
  assert.equal(out.find(r => r.id === 'r1')?.kind, 'room')
})

test('标题命中排在目标命中之前', () => {
  const tasks = [task('goal-hit', { title: 'x', goal: 'cafe' }), task('title-hit', { title: 'cafe 计划' })]
  assert.deepEqual(searchAll({ tasks, rooms: [], native: [], query: 'cafe' }).map(r => r.id), ['title-hit', 'goal-hit'])
})

test('不含已归档任务 / 会话；上限 50', () => {
  const tasks = [task('arch', { lifecycle: 'archived', title: 'zz' }), task('live', { title: 'zz' })]
  const rooms = [room('ra', { archivedAt: '2026-01-02T00:00:00.000Z', title: 'zz' }), room('rt', { taskLifecycle: 'archived', title: 'zz' })]
  assert.deepEqual(searchAll({ tasks, rooms, native: [], query: 'zz' }).map(r => r.id), ['live'])
  const many = Array.from({ length: 60 }, (_, i) => task(`t${String(i)}`, { title: 'zz' }))
  assert.equal(searchAll({ tasks: many, rooms: [], native: [], query: 'zz' }).length, SEARCH_LIMIT)
})

/** 真实投影：用 core-domain 的 `taskList` 与 core-service 的 `roomListOf` 从存储记录算出列表行（不是手写的简化对象）。 */
function realProjections(n: number): { readonly tasks: TaskListRow[]; readonly rooms: RoomListRow[] } {
  const at = (i: number): string => new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString()
  const tasks: Task[] = Array.from({ length: n }, (_, i) => ({
    task_id: `t${String(i)}`, goal: `目标 zz ${String(i)}\n第二行 说明`, title: `任务 ${String(i)} zz`, lifecycle: 'open', work_state: 'idle', pinned: i % 50 === 0, starred: false, created_at: at(i), updated_at: at(i),
  }) as Task)
  const rooms: Room[] = [
    ...tasks.map((t, i): Room => ({ room_id: `rt${String(i)}`, task_id: t.task_id, title: `任务会话 ${String(i)} zz`, state: 'active', created_at: at(i) })),
    ...Array.from({ length: n }, (_, i): Room => ({ room_id: `rs${String(i)}`, title: `独立会话 ${String(i)} zz`, state: 'active', created_at: at(i) })),
  ]
  const snapshot = { tasks, rooms, participants: [], messages: [], dispatches: [], executions: [], operations: [] }
  const reader = { get: () => undefined, list: (table: string) => (table === 'tasks' ? tasks : table === 'rooms' ? rooms : []) } as unknown as Parameters<typeof roomListOf>[0]
  return { tasks: taskList(snapshot, Date.UTC(2026, 0, 2)), rooms: roomListOf(reader) }
}

test('AC-006 / NFR-001：500 任务 + 500 会话（core-domain / core-service 真实投影）+ 500 原生会话下搜索 ≤ 100ms', () => {
  const { tasks, rooms } = realProjections(500)
  assert.equal(tasks.length, 500)
  assert.ok(rooms.length >= 500, '会话行来自 roomListOf')
  const nlist: NativeSessionList = { phase: 'ready', ids: Array.from({ length: 500 }, (_, i) => `n${String(i)}`), byId: {} }
  const byId: Record<string, NativeSessionList['byId'][string]> = {}
  for (const id of nlist.ids) byId[id] = { id, displayTitle: `原生 ${id} zz`, running: false, blank: false, updatedAt: 1_000 }
  const nativeRows = nativeSearchRowsOf({ ...nlist, byId }, { items: [], archivedSessionIds: [] }, { state: 'ready', ids: new Set(), covered: new Set(nlist.ids) })
  assert.equal(nativeRows.length, 500)
  const input = {
    tasks: tasks.map(t => ({ taskId: t.taskId, title: t.title, goal: t.goal, lifecycle: t.lifecycle, lastActivityAt: t.lastActivityAt })),
    rooms: rooms.map(r => ({ roomId: r.roomId, title: r.title, lastActivityAt: r.lastActivityAt, ...(r.taskId === undefined ? {} : { taskId: r.taskId }), ...(r.taskTitle === undefined ? {} : { taskTitle: r.taskTitle }) })),
    native: nativeRows, query: 'zz',
  }
  const start = performance.now()
  const out = searchAll(input)
  const ms = performance.now() - start
  assert.equal(out.length, SEARCH_LIMIT)
  assert.ok(ms <= 100, `搜索耗时 ${ms.toFixed(1)}ms 应 ≤ 100ms`)
})

test('F038-CODE-030：任务里的会话结果带 taskId，打开时落会话面「任务」档；独立 / 原生不带（落「独立」档）', () => {
  const rooms = [room('r-task', { title: 'zz 任务会话', taskId: 'T9', taskTitle: '修缓存' }), room('r-solo', { title: 'zz 独立会话' })]
  const native = [{ id: 'n1', title: 'zz 原生', lastActivityAt: '2026-01-01T00:00:00.000Z' }]
  const out = searchAll({ tasks: [], rooms, native, query: 'zz' })
  const by = (id: string) => out.find(r => r.id === id)!
  assert.equal(by('r-task').taskId, 'T9')
  assert.equal(by('r-task').subtitle, '任务 · 修缓存')
  assert.equal(by('r-solo').taskId, undefined)
  assert.deepEqual(pendingSelectOf(by('r-task')), { roomId: 'r-task', taskId: 'T9' })
  assert.deepEqual(pendingSelectOf(by('r-solo')), { roomId: 'r-solo' })
  assert.deepEqual(pendingSelectOf(by('n1')), { roomId: 'n1' })
})

test('F038-CODE-030 接线：搜索宿主打开会话类结果时经 pendingSelectOf 带 taskId（不手写 { roomId }）', () => {
  const src = readFileSync(new URL('../src/client/views/search-host.ts', import.meta.url), 'utf8')
  assert.match(src, /threadsPending\.set\(pendingSelectOf\(r\)\)/u)
})

// ---------------------------------------------------------------- F038-CODE-021 片段与三态

test('片段：目标命中在第二行时取命中那一行，两侧留字、截断处补「…」，命中词保留原大小写', () => {
  const goal = '补全安装段\n第二行说明：README 里的安装命令要能在全新机器上跑通，并且附上版本要求与常见报错的处理办法'
  const s = snippetOf(goal, 'readme')
  assert.ok(s !== undefined)
  assert.equal(s.hit, 'README')
  assert.equal(s.before, '第二行说明：')
  assert.ok(s.after.trimStart().startsWith('里的安装命令') && s.after.endsWith('…'), `右侧截断补省略号：${s.after}`)
  assert.equal(snippetOf('没有命中词', 'zzz'), undefined)
  assert.equal(snippetOf('abc', '   '), undefined)
  const far = snippetOf(`${'前'.repeat(60)}目标${'后'.repeat(60)}`, '目标')
  assert.ok(far !== undefined && far.before.startsWith('…') && far.after.endsWith('…'))
})

test('任务目标命中带片段；标题命中不带（标题已经可见）', () => {
  const tasks = [task('g', { title: '别的名字', goal: '第一行\n用 zz 做第二行的事' }), task('t', { title: 'zz 标题', goal: '无关' })]
  const out = searchAll({ tasks, rooms: [], native: [], query: 'zz' })
  assert.equal(out.find(r => r.id === 'g')?.snippet?.hit, 'zz')
  assert.equal(out.find(r => r.id === 't')?.snippet, undefined)
})

test('三态：任一源读取失败 → 错误行（写明哪些读不到及原因）；否则任一还在读 → 读取中；都读到 → 无状态行', () => {
  const ready = { status: 'ready' } as const
  assert.deepEqual(searchStatusOf({ tasks: ready, rooms: ready }), { kind: 'ready' })
  assert.deepEqual(searchStatusOf({ tasks: { status: 'loading' }, rooms: ready }), { kind: 'loading', text: SEARCH_STATUS_COPY.loading })
  assert.deepEqual(searchStatusOf({ tasks: { status: 'loading' }, rooms: { status: 'loading' } }), { kind: 'loading', text: SEARCH_STATUS_COPY.loading })
  const failed = searchStatusOf({ tasks: { status: 'error', message: '推送中断' }, rooms: ready })
  assert.deepEqual(failed, { kind: 'error', text: '读不到任务（推送中断）' })
  assert.equal(searchStatusOf({ tasks: { status: 'error', message: 'a' }, rooms: { status: 'error', message: 'b' } }).kind, 'error')
  assert.match((searchStatusOf({ tasks: { status: 'error', message: 'a' }, rooms: { status: 'error', message: 'b' } }) as { text: string }).text, /任务（a）、会话（b）/u)
  assert.equal(searchStatusOf({ tasks: { status: 'loading' }, rooms: { status: 'error', message: 'b' } }).kind, 'error', '失败优先于读取中')
})

test('F038-CODE-021 接线：搜索宿主带状态与重试，弹层渲染状态行（loading / error 带重试）与片段', () => {
  const host = readFileSync(new URL('../src/client/views/search-host.ts', import.meta.url), 'utf8')
  assert.match(host, /searchStatusOf\(\{ tasks: sourceOf\(state\.taskList\), rooms: sourceOf\(roomList\) \}\)/u)
  assert.match(host, /session\?\.store\.retryTaskList\(\)/u)
  const ui = readFileSync(new URL('../src/client/views/command-search.tsx', import.meta.url), 'utf8')
  for (const anchor of ['data-command-search-kind={r.kind}', 'data-command-search-state="loading"', 'data-command-search-state="error"', 'data-command-search-retry=""', 'data-command-search-snippet=""']) assert.ok(ui.includes(anchor), `弹层缺 ${anchor}`)
  assert.match(readFileSync(new URL('../src/client/workbench.tsx', import.meta.url), 'utf8'), /status=\{search\.status\} onRetry=\{search\.retry\}/u)
})

// ---------------------------------------------------------------- F013 T016 任务编号

test('F013 FR-003：按编号命中（不区分大小写；完整编号或带连字符的前缀），排在标题命中之前；结果带编号', () => {
  const tasks = [
    task('t-title', { title: 'ATL-12 的回归', lastActivityAt: '2026-02-01T00:00:00.000Z' }),
    task('t-key', { title: '缓存层', key: 'ATL-12' }),
    task('t-other', { title: '别的', key: 'ATL-120' }),
    task('t-old', { title: '旧任务' }),
  ]
  const out = searchAll({ tasks, rooms: [], native: [], query: 'atl-12' })
  assert.deepEqual(out.map(r => [r.id, r.matched]), [['t-key', 'key'], ['t-other', 'key'], ['t-title', 'title']], '编号命中在前；ATL-120 以 atl-12 为前缀')
  assert.equal(out.find(r => r.id === 't-key')?.key, 'ATL-12')
  assert.equal(out.find(r => r.id === 't-title')?.key, undefined, '没有编号的任务不带')
  assert.deepEqual(searchAll({ tasks, rooms: [], native: [], query: 'ATL-12' }).map(r => r.id)[0], 't-key')
})

test('F013：不带连字符的查询不按编号前缀命中（「atl」不把所有任务都排到前面）；编号命中的任务不再重复出现', () => {
  const tasks = [task('a', { title: 'atlas 迁移', key: 'ATL-1' }), task('b', { title: '别的', key: 'ATL-2' })]
  const out = searchAll({ tasks, rooms: [], native: [], query: 'atl' })
  assert.deepEqual(out.map(r => [r.id, r.matched]), [['a', 'title']])
  assert.equal(out[0]?.key, 'ATL-1', '标题命中也带编号（结果列表显示在标题前）')
  assert.equal(searchAll({ tasks, rooms: [], native: [], query: 'ATL-1' }).filter(r => r.id === 'a').length, 1)
})

test('F013 IR-004 / UX-003 接线：搜索宿主的任务映射带 key；搜索结果在标题前显示编号，v2.0 任务行按开关在副行显示编号（无编号回退状态）', () => {
  const host = readFileSync(new URL('../src/client/views/search-host.ts', import.meta.url), 'utf8')
  assert.match(host, /t\.key === undefined \? \{\} : \{ key: t\.key \}/u)
  const list = readFileSync(new URL('../src/client/views/task-list.tsx', import.meta.url), 'utf8')
  assert.match(list, /<small>\{showKey && row\.key !== undefined \? <span data-task-key="">\{row\.key\}<\/span> : TASK_STATUS_COPY\[row\.status\]/u)
  const view = readFileSync(new URL('../src/client/views/command-search.tsx', import.meta.url), 'utf8')
  assert.match(view, /r\.key !== undefined && <span data-search-key=/u)
})
