/**
 * F011 T022（FR-002 / FR-011，UX-001 / UX-002）—— 会话面「独立 / 任务」两类的纯模型：哪些 Room 进哪一类、行文案、搜索、排序与计数。
 * 行数据来自 Core 推送流 `orkestProjection.watchRoomList`（design §4 `RoomListRow`）。已归档任务的会话默认不列，打开「已归档」才看。
 * 空 / 加载 / 错误文案不得含布局契约禁用词（`layout-contract.json` 负向断言）。
 * @module @qiaozhi/orkest-core-ui/client/views/threads/threads-model
 */
import { agoText } from '../../copy.ts'

/** design §4 的 `RoomListRow`（Core 投影）——这里只取界面用到的字段。 */
export interface RoomListRowLike {
  readonly projectId?: string
  readonly projectTitle?: string
  readonly roomId: string
  readonly taskId?: string
  readonly taskTitle?: string
  readonly taskLifecycle?: 'open' | 'closed' | 'archived'
  readonly title: string
  readonly state: 'active' | 'ended'
  readonly createdAt: string
  readonly lastActivityAt: string
  /** 最近一条派工的组合快照（没派过工时缺省）。 */
  readonly lastCombo?: { readonly comboRef: string; readonly label: string }
  readonly endReason?: 'user' | 'task_lifecycle'
  /** 有 pending_start / submitted 的派工。 */
  readonly inFlight?: boolean
  readonly closing?: { readonly action: string }
  /** BUG-20261012008：会话归档时刻（只有已结束的会话能归档）；未归档时缺省。 */
  readonly archivedAt?: string
  /** F038（DR-002）：会话置顶（缺省 false）。 */
  readonly pinned?: boolean
}

export type RoomCategory = 'solo' | 'task'

export const ROOM_LIST_COPY = {
  loading: '正在读取会话…',
  empty: '这一类下还没有会话。',
  error: '会话列表读不出来：推送中断，正在重连。',
  pick: '从左栏选一个会话，或点「＋」新建。',
  neverDispatched: '还没派给任何执行组合',
} as const

export interface RoomRow {
  readonly projectId?: string
  readonly projectTitle?: string
  readonly roomId: string
  readonly taskId?: string
  readonly title: string
  /** 所属任务（只在任务类出现）。 */
  readonly taskLabel?: string
  /** `<最近执行组合> · <相对时间>`；没派过工写「还没派给任何执行组合 · <相对时间>」。 */
  readonly subtitle: string
  /** 已结束 / 任务已关闭等状态字样；活跃且任务进行中时缺省。 */
  readonly stateLabel?: string
  readonly ended: boolean
  /** BUG-20261012008：会话本身已归档（不含「所属任务已归档」）。 */
  readonly archived: boolean
  /** F038（DR-002）：会话置顶（缺省 false）。 */
  readonly pinned: boolean
  /** F038（FR-004）：最近活动时刻（左栏排序键）。 */
  readonly lastActivityAt: string
  /** F038（FR-004）：创建时刻（「创建时间」排序键）。 */
  readonly createdAt?: string
}

const TASK_STATE: Readonly<Record<string, string>> = { closed: '任务已关闭', archived: '任务已归档' }

function stateLabelOf(row: RoomListRowLike): string | undefined {
  const parts = [row.state === 'ended' ? '已结束' : undefined, row.archivedAt === undefined ? undefined : '已归档', row.taskLifecycle === undefined ? undefined : TASK_STATE[row.taskLifecycle]].filter((x): x is string => x !== undefined)
  return parts.length === 0 ? undefined : parts.join(' · ')
}

const inCategory = (row: RoomListRowLike, category: RoomCategory): boolean => (category === 'solo' ? row.taskId === undefined : row.taskId !== undefined)

/** 默认不列：会话本身已归档（BUG-20261012008），或所属任务已归档。 */
const hiddenByArchive = (row: RoomListRowLike): boolean => row.archivedAt !== undefined || row.taskLifecycle === 'archived'

/**
 * @param opts.archived - true 把已归档的会话（会话本身已归档，或所属任务已归档）加回列表、行上带标记；false（缺省）不含它们
 *   （与基线稿 `f011-archive-filter` 一致：打开「已归档」是加回、带标记，不是只看已归档）。BUG-20261012008 起独立类也受它约束。
 */
export function roomRowsOf(rows: readonly RoomListRowLike[], category: RoomCategory, opts: { readonly now?: number; readonly archived?: boolean; readonly query?: string } = {}): readonly RoomRow[] {
  const archived = opts.archived === true
  const q = opts.query?.trim().toLowerCase() ?? ''
  return rows
    .filter(row => inCategory(row, category))
    .filter(row => archived || !hiddenByArchive(row))
    .filter(row => q === '' || row.title.toLowerCase().includes(q) || (row.taskTitle ?? '').toLowerCase().includes(q))
    .sort((a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt) || a.roomId.localeCompare(b.roomId))
    .map(row => {
      const ago = agoText(row.lastActivityAt, opts.now)
      const stateLabel = stateLabelOf(row)
      return {
        roomId: row.roomId,
        ...(row.taskId === undefined ? {} : { taskId: row.taskId }),
        title: row.title,
        ...(category === 'task' && row.taskTitle !== undefined ? { taskLabel: row.taskTitle } : {}),
        subtitle: `${row.lastCombo?.label ?? ROOM_LIST_COPY.neverDispatched} · ${ago}`,
        ...(stateLabel === undefined ? {} : { stateLabel }),
        ended: row.state === 'ended',
        archived: row.archivedAt !== undefined,
        pinned: row.pinned === true,
        lastActivityAt: row.lastActivityAt,
        ...(row.projectId === undefined ? {} : { projectId: row.projectId }),
        ...(row.projectTitle === undefined ? {} : { projectTitle: row.projectTitle }),
        ...(row.createdAt === '' ? {} : { createdAt: row.createdAt }),
      }
    })
}

/** 分类计数：独立 = 无任务且未归档的 Room；任务 = 有任务、会话与任务都未归档的 Room。 */
export function roomCountsOf(rows: readonly RoomListRowLike[]): Readonly<Record<RoomCategory, number>> {
  return {
    solo: rows.filter(r => r.taskId === undefined && !hiddenByArchive(r)).length,
    task: rows.filter(r => r.taskId !== undefined && !hiddenByArchive(r)).length,
  }
}

/** F056-CODE-022（设计 §6）：会话面净宽低于 820px 时收起左栏为抽屉，单列留给会话正文与输入区。 */
export const THREADS_SINGLE_COL_WIDTH = 820

export function threadsSingleColumnOf(netWidth: number): boolean {
  return netWidth > 0 && netWidth < THREADS_SINGLE_COL_WIDTH
}
