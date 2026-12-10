/**
 * F038 T013 / T015（`FR-003` / `FR-005` / `NFR-003` / `AC-003` / `AC-005`；design §2 / §6）—— 会话面左栏的纯模型：
 * - 两档「独立 | 任务」（去掉「dsh」分类），原生 dsh 会话按归属并入「独立」、与 Orkest 独立会话混排（行样式一致）；
 *   原生会话一律经 `nativeOpenable`（成员会话清单判定，含目录世代）——清单未知时一个都不列（静默失效 #39）。
 * - 归档视图：只列已归档条目，逐行标明四种归档原因（会话自身 / 所属任务 / 两者 / 原生），计数按行（一个会话只计一次）。
 * 只算数据，不渲染。
 * @module @qiaozhi/orkest-core-ui/client/views/rail/thread-rail-model
 */
import { PROJECT_SECTION_COPY, projectSectionsOf } from './project-sections.ts'
import { agoText } from '../../copy.ts'
import { nativeRowsOf } from '../threads/native-model.ts'
import type { MemberIds, NativeSessionList, NativeWorkspaceSnapshot } from '../threads/native-model.ts'
import { ROOM_LIST_COPY } from '../threads/threads-model.ts'
import { roomRowsOf } from '../threads/threads-model.ts'
import type { RoomListRowLike } from '../threads/threads-model.ts'

import { sortRailRows } from './rail-view-state.ts'
import type { RailSort } from './rail-view-state.ts'

export type ThreadRailCategory = 'solo' | 'task'

/** 会话面分段开关的两档：默认「独立」（FR-003）。 */
export const THREAD_RAIL_CATEGORIES: readonly { readonly id: ThreadRailCategory; readonly label: string }[] = [
  { id: 'solo', label: '独立' },
  { id: 'task', label: '任务' },
]

export const THREAD_RAIL_COPY = {
  pinned: '置顶',
  sessions: '会话',
  pinnedEmpty: '暂无置顶会话',
  empty: '这一类下还没有会话。',
  archiveEmpty: '暂无归档会话',
  archiveHeader: (n: number): string => `归档会话 · ${n}`,
} as const

/** F038（FR-005）：会话归档的四种原因（计数按行、一个会话只计一次）。 */
export type ThreadArchiveReason = 'room' | 'task' | 'both' | 'native'

/** 每种原因的恢复动作文案（UI 据此给按钮与确认框）。 */
export const THREAD_ARCHIVE_RESTORE: Readonly<Record<ThreadArchiveReason, string>> = {
  room: '取消归档',
  task: '恢复所属任务',
  both: '先恢复所属任务',
  native: '取消归档',
}

export interface ThreadRailRow {
  /** F012：所属项目（经有效任务取，`DR-005`）。 */
  readonly projectId?: string
  readonly projectTitle?: string
  readonly key: string
  readonly kind: 'orkest' | 'native'
  readonly title: string
  readonly subtitle: string
  readonly pinned: boolean
  readonly archived: boolean
  readonly lastActivityAt: string
  /** 缺省 = 创建时间未知（「创建时间」排序排末尾）。 */
  readonly createdAt?: string
  readonly stateLabel?: string
  readonly ended?: boolean
  readonly running?: boolean
  /** 归档视图里该行的归档原因（正常视图缺省，FR-005）。 */
  readonly archiveReason?: ThreadArchiveReason
}

export interface ThreadRailSection {
  readonly key: 'pinned' | 'sessions' | `project:${string}`
  readonly title: string
  readonly rows: readonly ThreadRailRow[]
  readonly empty?: string
}

export interface ThreadRailModel {
  /** 归档视图的视图行标题（如「归档会话 · N」；「← 返回」由视图行按钮给，不重复）；正常视图缺省。 */
  readonly archiveHeader?: string
  readonly sections: readonly ThreadRailSection[]
}

export interface ThreadRailInput {
  readonly rooms: readonly RoomListRowLike[]
  readonly list: NativeSessionList | undefined
  readonly workspaces: NativeWorkspaceSnapshot | undefined
  readonly member: MemberIds
  readonly category: ThreadRailCategory
  readonly view: { readonly sort: RailSort; readonly archived: boolean; readonly query?: string; readonly selectedId?: string; readonly now?: number }
  /** F038（IR-004）：原生会话创建时间（ms，按会话 id）；缺省 = 未取到，行 createdAt 缺省（排序排末尾）。 */
  readonly nativeCreatedAt?: Readonly<Record<string, number>>
  /** F046 FR-006：Core 报告的 profile 目录；给出时专用工作区的会话不进列表（含已归档视图）。 */
  readonly profileDir?: string
}

const inCategory = (r: RoomListRowLike, category: ThreadRailCategory): boolean => (category === 'solo' ? r.taskId === undefined : r.taskId !== undefined)
const reasonOf = (r: RoomListRowLike): ThreadArchiveReason => {
  const self = r.archivedAt !== undefined
  const task = r.taskLifecycle === 'archived'
  return self && task ? 'both' : self ? 'room' : 'task'
}
const subtitleOf = (r: RoomListRowLike, now: number | undefined): string => `${r.lastCombo?.label ?? ROOM_LIST_COPY.neverDispatched} · ${agoText(r.lastActivityAt, now)}`

const orkestRow = (r: RoomListRowLike, extra: Partial<ThreadRailRow> = {}): ThreadRailRow => ({
  key: r.roomId, kind: 'orkest', title: r.title, subtitle: subtitleOf(r, undefined), pinned: r.pinned === true, archived: r.archivedAt !== undefined,
  lastActivityAt: r.lastActivityAt, ...(r.createdAt === '' ? {} : { createdAt: r.createdAt }), ...extra,
})

/** 会话面左栏模型：正常视图置顶 / 会话两节（原生并入「独立」）；归档视图只列已归档 + 标题计数 + 四种原因。 */
/** F012 `FR-009` / F053 `FR-005`：两档与任务左栏同一个分节函数；独立会话带项目（F053）即进项目分节，dsh 原生与无项目会话归「未归属项目」。 */
function groupedSessions(rows: readonly ThreadRailRow[]): readonly ThreadRailSection[] {
  const { sections, rest } = projectSectionsOf(rows)
  if (sections.length === 0) return [{ key: 'sessions', title: THREAD_RAIL_COPY.sessions, rows, ...(rows.length === 0 ? { empty: THREAD_RAIL_COPY.empty } : {}) }]
  return [
    ...sections.map((s): ThreadRailSection => ({ key: `project:${s.projectId}`, title: s.title, rows: s.rows })),
    ...(rest.length === 0 ? [] : [{ key: 'sessions' as const, title: PROJECT_SECTION_COPY.unassigned, rows: rest }]),
  ]
}

export function threadRailModel(input: ThreadRailInput): ThreadRailModel {
  const { view } = input
  if (view.archived) return archiveModel(input)

  const orkest = roomRowsOf(input.rooms, input.category, {
    ...(view.query === undefined ? {} : { query: view.query }),
    archived: false,
    ...(view.now === undefined ? {} : { now: view.now }),
  }).map((r): ThreadRailRow => ({
    key: r.roomId, kind: 'orkest', title: r.title, subtitle: r.subtitle, pinned: r.pinned, archived: r.archived, lastActivityAt: r.lastActivityAt, ended: r.ended,
    ...(r.projectId === undefined ? {} : { projectId: r.projectId }), ...(r.projectTitle === undefined ? {} : { projectTitle: r.projectTitle }),
    ...(r.createdAt === undefined ? {} : { createdAt: r.createdAt }), ...(r.stateLabel === undefined ? {} : { stateLabel: r.stateLabel }),
  }))
  const native = input.category === 'solo'
    ? nativeRowsOf(input.list, input.workspaces, input.member, {
      archived: false,
      ...(input.profileDir === undefined ? {} : { profileDir: input.profileDir }),
      ...(view.query === undefined ? {} : { query: view.query }),
      ...(view.selectedId === undefined ? {} : { selectedId: view.selectedId }),
    }).map((r): ThreadRailRow => {
      const createdAt = input.nativeCreatedAt?.[r.id]
      return { key: r.id, kind: 'native', title: r.title, subtitle: r.subtitle, pinned: r.pinned, archived: r.archived, lastActivityAt: new Date(r.updatedAt).toISOString(), running: r.running, ...(createdAt === undefined ? {} : { createdAt: new Date(createdAt).toISOString() }) }
    })
    : []
  const merged = sortRailRows([...orkest, ...native], view.sort)
  const pinned = merged.filter(r => r.pinned)
  const rest = merged.filter(r => !r.pinned)
  return {
    sections: [
      { key: 'pinned', title: THREAD_RAIL_COPY.pinned, rows: pinned, ...(pinned.length === 0 ? { empty: THREAD_RAIL_COPY.pinnedEmpty } : {}) },
      ...groupedSessions(rest),
    ],
  }
}

/** 归档视图：只列已归档（会话自身归档 或 所属任务归档；原生按 `archivedSessionIds`），逐行标原因，计数按行。 */
function archiveModel(input: ThreadRailInput): ThreadRailModel {
  const { view } = input
  const rows: ThreadRailRow[] = []
  for (const r of input.rooms) {
    if (!inCategory(r, input.category)) continue
    if (r.archivedAt === undefined && r.taskLifecycle !== 'archived') continue
    rows.push(orkestRow(r, { archived: true, archiveReason: reasonOf(r) }))
  }
  if (input.category === 'solo') {
    for (const n of nativeRowsOf(input.list, input.workspaces, input.member, { archived: true, ...(view.query === undefined ? {} : { query: view.query }), ...(input.profileDir === undefined ? {} : { profileDir: input.profileDir }) })) {
      if (!n.archived) continue
      rows.push({ key: n.id, kind: 'native', title: n.title, subtitle: n.subtitle, pinned: n.pinned, archived: true, lastActivityAt: new Date(n.updatedAt).toISOString(), running: n.running, archiveReason: 'native' })
    }
  }
  const sorted = sortRailRows(rows, view.sort)
  return {
    archiveHeader: THREAD_RAIL_COPY.archiveHeader(sorted.length),
    sections: [{ key: 'sessions', title: '', rows: sorted, ...(sorted.length === 0 ? { empty: THREAD_RAIL_COPY.archiveEmpty } : {}) }],
  }
}
