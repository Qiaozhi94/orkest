/**
 * F038 T013（`FR-003` / `NFR-003` / `AC-003`；design §2 / §8）—— 会话面左栏纯模型：
 * 两档「独立 | 任务」（无「dsh」分类）；原生会话并入「独立」混排；成员清单判定（含未知不列）；置顶 / 会话两节。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { THREAD_RAIL_CATEGORIES, threadRailModel } from '../src/client/views/rail/thread-rail-model.ts'
import type { MemberIds, NativeSessionList, NativeWorkspaceSnapshot } from '../src/client/views/threads/native-model.ts'
import type { RoomListRowLike } from '../src/client/views/threads/threads-model.ts'

const room = (roomId: string, over: Partial<RoomListRowLike> = {}): RoomListRowLike => ({
  roomId, title: roomId, state: 'active', createdAt: '2026-01-01T00:00:00.000Z', lastActivityAt: '2026-01-01T00:00:00.000Z', ...over,
})
const ready = (...ids: string[]): MemberIds => ({ state: 'ready', ids: new Set(ids) })
const native = (id: string, updatedAt: string, over: Partial<NativeSessionList['byId'][string]> = {}) => ({ id, displayTitle: id, running: false, blank: false, updatedAt: Date.parse(updatedAt), ...over })
const list: NativeSessionList = { phase: 'ready', ids: ['n1', 'ses_member'], byId: { n1: native('n1', '2026-01-02T00:00:00.000Z'), ses_member: native('ses_member', '2026-01-03T00:00:00.000Z') } }
const workspaces: NativeWorkspaceSnapshot = { items: [], archivedSessionIds: [] }

test('两档只有「独立 | 任务」，没有「dsh」分类', () => {
  assert.deepEqual(THREAD_RAIL_CATEGORIES.map(c => [c.id, c.label]), [['solo', '独立'], ['task', '任务']])
})

test('独立：Orkest 独立会话与原生会话混排（同样式）；任务档只列属于任务的会话', () => {
  const rooms = [room('s1', { lastActivityAt: '2026-01-05T00:00:00.000Z' }), room('t1', { taskId: 'tsk', taskTitle: '任务A' })]
  const solo = threadRailModel({ rooms, list, workspaces, member: ready('ses_member'), category: 'solo', view: { sort: 'updated', archived: false } })
  assert.deepEqual(solo.sections.flatMap(s => s.rows.map(r => r.key)).sort(), ['n1', 's1'])
  assert.deepEqual(solo.sections.flatMap(s => s.rows).find(r => r.key === 'n1')?.kind, 'native')
  const task = threadRailModel({ rooms, list, workspaces, member: ready('ses_member'), category: 'task', view: { sort: 'updated', archived: false } })
  assert.deepEqual(task.sections.flatMap(s => s.rows.map(r => r.key)), ['t1'])
})

test('清单未知：原生会话一个都不列；成员会话与子代理不列', () => {
  const unknown: MemberIds = { state: 'unknown' }
  const m = threadRailModel({ rooms: [room('s1')], list, workspaces, member: unknown, category: 'solo', view: { sort: 'updated', archived: false } })
  assert.deepEqual(m.sections.flatMap(s => s.rows.map(r => r.key)), ['s1'], '清单未知 → 不列原生会话，Orkest 独立会话照常')
  const memberList: NativeSessionList = { phase: 'ready', ids: ['n1', 'ses_member', 'sub1'], byId: { ...list.byId, sub1: native('sub1', '2026-01-04T00:00:00.000Z', { origin: 'subagent' }) } }
  const m2 = threadRailModel({ rooms: [], list: memberList, workspaces, member: ready('ses_member'), category: 'solo', view: { sort: 'updated', archived: false } })
  assert.deepEqual(m2.sections.flatMap(s => s.rows.map(r => r.key)), ['n1'], '成员会话与子代理会话都不列')
})

test('置顶 / 会话两节：置顶的在置顶节、按排序；更新时间倒序', () => {
  const rooms = [room('s1', { pinned: true, lastActivityAt: '2026-01-10T00:00:00.000Z' }), room('s2', { lastActivityAt: '2026-01-09T00:00:00.000Z' })]
  const m = threadRailModel({ rooms, list: undefined, workspaces, member: ready(), category: 'solo', view: { sort: 'updated', archived: false } })
  assert.deepEqual(m.sections.map(s => s.key), ['pinned', 'sessions'])
  assert.deepEqual(m.sections[0]!.rows.map(r => r.key), ['s1'])
  assert.deepEqual(m.sections[1]!.rows.map(r => r.key), ['s2'])
})

test('创建时间排序：原生会话按 nativeCreatedAt 参与混排；缺值排末尾（两种排序次序相反）', () => {
  const rooms = [room('a', { createdAt: '2026-01-05T00:00:00.000Z', lastActivityAt: '2026-01-01T00:00:00.000Z' })]  // 晚创建早更新
  const nlist: NativeSessionList = { phase: 'ready', ids: ['n1', 'n2'], byId: { n1: native('n1', '2026-01-01T00:00:00.000Z'), n2: native('n2', '2026-01-02T00:00:00.000Z') } }
  const nativeCreatedAt = { n1: Date.parse('2026-01-01T00:00:00.000Z') }  // n1 早创建晚更新；n2 缺值
  const created = threadRailModel({ rooms, list: nlist, workspaces, member: ready(), category: 'solo', nativeCreatedAt, view: { sort: 'created', archived: false } })
  assert.deepEqual(created.sections.flatMap(s => s.rows).map(r => r.key), ['a', 'n1', 'n2'], '创建时间倒序、缺值末尾')
  const updated = threadRailModel({ rooms, list: nlist, workspaces, member: ready(), category: 'solo', nativeCreatedAt, view: { sort: 'updated', archived: false } })
  assert.deepEqual(updated.sections.flatMap(s => s.rows).map(r => r.key), ['n2', 'a', 'n1'], '更新时间倒序（与创建时间次序相反）')
})

test('归档视图：只列已归档、四种原因逐行标明、标题计数按行；正常视图不含已归档', () => {
  const rooms = [
    room('s1', { archivedAt: '2026-01-02T00:00:00.000Z' }),
    room('t1', { taskId: 'tsk', taskTitle: 'T', taskLifecycle: 'archived' }),
    room('b1', { taskId: 'tsk2', taskTitle: 'T2', taskLifecycle: 'archived', archivedAt: '2026-01-02T00:00:00.000Z' }),
    room('n1'),
  ]
  const nlist: NativeSessionList = { phase: 'ready', ids: ['ns'], byId: { ns: native('ns', '2026-01-03T00:00:00.000Z') } }
  const ws: NativeWorkspaceSnapshot = { items: [], archivedSessionIds: ['ns'] }

  const soloArchive = threadRailModel({ rooms, list: nlist, workspaces: ws, member: ready(), category: 'solo', view: { sort: 'updated', archived: true } })
  assert.deepEqual(soloArchive.sections.flatMap(s => s.rows).map(r => [r.key, r.archiveReason]).sort(), [['ns', 'native'], ['s1', 'room']])
  assert.match(soloArchive.archiveHeader ?? '', /归档会话 · 2/u)

  const taskArchive = threadRailModel({ rooms, list: undefined, workspaces: ws, member: ready(), category: 'task', view: { sort: 'updated', archived: true } })
  assert.deepEqual(taskArchive.sections.flatMap(s => s.rows).map(r => [r.key, r.archiveReason]).sort(), [['b1', 'both'], ['t1', 'task']])

  // 正常视图不含任何已归档条目
  const normal = threadRailModel({ rooms, list: undefined, workspaces: ws, member: ready(), category: 'task', view: { sort: 'updated', archived: false } })
  assert.deepEqual(normal.sections.flatMap(s => s.rows).map(r => r.key), [])
  assert.equal(threadRailModel({ rooms: [room('x')], list: undefined, workspaces: ws, member: ready(), category: 'solo', view: { sort: 'updated', archived: true } }).sections[0]!.empty, '暂无归档会话')
})

test('F038-CODE-018 / NFR-003：已归档的成员会话与子代理会话也不出现在归档视图里；清单未知时归档视图不列任何原生会话', () => {
  const nlist: NativeSessionList = {
    phase: 'ready', ids: ['arch_ok', 'arch_member', 'arch_sub', 'arch_new'],
    byId: {
      arch_ok: native('arch_ok', '2026-01-03T00:00:00.000Z'), arch_member: native('arch_member', '2026-01-04T00:00:00.000Z'),
      arch_sub: native('arch_sub', '2026-01-05T00:00:00.000Z', { origin: 'subagent' }), arch_new: native('arch_new', '2026-01-06T00:00:00.000Z'),
    },
  }
  const ws: NativeWorkspaceSnapshot = { items: [], archivedSessionIds: ['arch_ok', 'arch_member', 'arch_sub', 'arch_new'] }
  const member: MemberIds = { state: 'ready', ids: new Set(['arch_member']), covered: new Set(['arch_ok', 'arch_member', 'arch_sub']) }
  const archive = threadRailModel({ rooms: [], list: nlist, workspaces: ws, member, category: 'solo', view: { sort: 'updated', archived: true } })
  assert.deepEqual(archive.sections.flatMap(s => s.rows).map(r => r.key), ['arch_ok'], '成员 / 子代理 / 清单未覆盖的新目录项都不在归档视图里')
  assert.match(archive.archiveHeader ?? '', /归档会话 · 1/u)
  const unknown = threadRailModel({ rooms: [], list: nlist, workspaces: ws, member: { state: 'unknown' }, category: 'solo', view: { sort: 'updated', archived: true } })
  assert.deepEqual(unknown.sections.flatMap(s => s.rows), [], '清单未知：一个都不列')
})

// ---- F053 T010（`FR-005`、`AC-005`）：「独立」档与任务面同一套分节；dsh 原生与无项目会话在「未归属项目」。

test('F053：「独立」档按项目分节——置顶 → 项目分节（节内最近活动倒序）→ 未归属项目（含 dsh 原生）', () => {
  const rooms = [
    room('s-a1', { projectId: 'p-a', projectTitle: '甲', lastActivityAt: '2026-01-04T00:00:00.000Z' }),
    room('s-b', { projectId: 'p-b', projectTitle: '乙', lastActivityAt: '2026-01-06T00:00:00.000Z' }),
    room('s-a2', { projectId: 'p-a', projectTitle: '甲', lastActivityAt: '2026-01-05T00:00:00.000Z' }),
    room('s-plain', { lastActivityAt: '2026-01-07T00:00:00.000Z' }),
    room('s-gone', { projectId: 'p-gone', lastActivityAt: '2026-01-01T00:00:00.000Z' }),
  ]
  const solo = threadRailModel({ rooms, list, workspaces, member: ready('ses_member'), category: 'solo', view: { sort: 'updated', archived: false } })
  assert.deepEqual(solo.sections.map(s => [s.key, s.title, s.rows.map(r => r.key)]), [
    ['pinned', '置顶', []],
    ['project:p-b', '乙', ['s-b']],
    ['project:p-a', '甲', ['s-a2', 's-a1']],
    ['project:p-gone', '未知项目', ['s-gone']],
    ['sessions', '未归属项目', ['s-plain', 'n1']],
  ])
})

test('F053：「独立」档没有带项目的会话时与现状相同（只有「置顶」「会话」，不出「未归属项目」）', () => {
  const solo = threadRailModel({ rooms: [room('s1')], list, workspaces, member: ready('ses_member'), category: 'solo', view: { sort: 'updated', archived: false } })
  assert.deepEqual(solo.sections.map(s => [s.key, s.title]), [['pinned', '置顶'], ['sessions', '会话']])
})
