/**
 * F011（FR-002 / FR-012，NFR-003）—— 会话面 dsh 分类的纯模型：哪些 dsh 会话可以在浏览器里列出与打开、行文案、新建时取哪个工作区。
 *
 * 成员判定以 Core 的成员会话清单为准（`orkestProjection.memberSessionIds`，来自持久执行引用；Core 预分配的 `ses_…` id 不带
 * 执行器前缀，前缀不作依据，design §2 / DOC-001），另排除子代理会话（`origin = subagent`）。清单读不到时一律不列、不打开——
 * 浏览器打开成员会话会触发 dsh 自带恢复抢走写句柄（静默失效 #19 / BUG-20261007007）。
 * @module @qiaozhi/orkest-core-ui/client/views/threads/native-model
 */
import { isHostTerminalSession } from '../../host-terminal-workspace.ts'

/** 上游 `SessionSummary` 用到的最小面（`@deepseek-ai/dsh-session-controller` 客户端契约）。 */
export interface NativeSessionSummary {
  readonly id: string
  readonly displayTitle: string
  readonly cwd?: string
  readonly origin?: 'subagent'
  readonly running: boolean
  readonly blank: boolean
  readonly updatedAt: number
}

/** 上游 `SessionListState` 的最小面。 */
export interface NativeSessionList {
  readonly ids: readonly string[]
  readonly byId: Readonly<Record<string, NativeSessionSummary>>
  readonly phase: string
}

/** 上游 `WorkspaceSnapshot` 的最小面。 */
export interface NativeWorkspaceSnapshot {
  readonly items: readonly { readonly workspaceId: string; readonly path: string; readonly sessionIds: readonly string[]; readonly updatedAt: string }[]
  readonly archivedSessionIds: readonly string[]
  /** F038（DR-002；T001 探针实测）：原生会话置顶集合（Host 级；缺省 = 该版本没有，视作空）。 */
  readonly pinnedSessionIds?: readonly string[]
}

/** 成员会话清单：`unknown` = 还没读到或读取失败（此时 dsh 分类不列任何会话）。 */
/**
 * 成员会话清单：`unknown` = 还没读到或读取失败（此时 dsh 分类不列任何会话）。`covered` = 请求清单那一刻 dsh 目录里已有的会话 id：
 * 清单只对它们有效——之后新出现的目录项（可能是刚开跑的成员会话）在下一份清单回来前不列、不可打开（F011-CODE-002）。
 * 缺省（旧调用方）按全覆盖处理。
 */
export type MemberIds = { readonly state: 'unknown'; readonly reason?: string } | { readonly state: 'ready'; readonly ids: ReadonlySet<string>; readonly covered?: ReadonlySet<string> }

export const NATIVE_COPY = {
  filterUnknown: '读不到成员会话清单，暂不显示 dsh 会话',
  filterLoading: '正在读取成员会话清单，dsh 会话稍后显示…',
  servicesMissing: 'dsh 会话服务未就绪，暂时无法列出 dsh 会话',
  empty: '这一类下还没有会话。',
  openInDsh: '在 dsh 会话页打开',
  memberRefused: '这是 Orkest 成员的会话，请在任务的会话里查看，不能在这里打开',
  archiveActive: '这个 dsh 会话正在运行：要先停止它再归档吗？',
} as const

/**
 * 能否在浏览器里列出 / 打开该会话。列表、搜索结果、本地记忆恢复、打开、兜底打开都经它（AC-002）。
 * @returns `true` = 可以；清单未知或是成员 / 子代理会话 = `false`。
 */
export function nativeOpenable(id: string, member: MemberIds, origin: 'subagent' | undefined): boolean {
  if (member.state !== 'ready') return false
  if (member.covered !== undefined && !member.covered.has(id)) return false
  return origin !== 'subagent' && !member.ids.has(id)
}

export interface NativeRow {
  readonly id: string
  readonly title: string
  /** 副行：`dsh · <工作目录末段>`。 */
  readonly subtitle: string
  readonly updatedAt: number
  readonly running: boolean
  readonly archived: boolean
  /** F038（DR-002）：原生会话置顶。 */
  readonly pinned: boolean
}

const lastSegment = (p: string | undefined): string | undefined => {
  if (p === undefined || p === '') return undefined
  const parts = p.replace(/[\\/]+$/, '').split(/[\\/]/)
  return parts[parts.length - 1] || undefined
}

/**
 * dsh 分类的行：只取 Host 列表成员（`ids`）里可打开的；`archived` 为 true 时把已归档的加回列表（行带 `archived` 标记，与基线稿
 * `f011-threads-native-archive` 一致），缺省不含已归档；按最近更新降序。
 * 空白会话（`blank`）只在它是当前选中项时列出——与上游浏览器一致，避免「＋」复用的空白会话堆在列表里。
 */
/**
 * F046 FR-006：`opts.profileDir` 给出时，专用工作区（`<profileDir>/orkest/host-terminal`，`host-terminal-workspace.ts`）里的会话一律不列——空白与否都不列。
 */
export function nativeRowsOf(list: NativeSessionList | undefined, workspaces: NativeWorkspaceSnapshot | undefined, member: MemberIds, opts: { readonly archived: boolean; readonly selectedId?: string; readonly query?: string; readonly profileDir?: string }): readonly NativeRow[] {
  if (list === undefined || member.state !== 'ready') return []
  const archivedIds = new Set(workspaces?.archivedSessionIds ?? [])
  const pinnedIds = new Set(workspaces?.pinnedSessionIds ?? [])
  const q = opts.query?.trim().toLowerCase() ?? ''
  const rows: NativeRow[] = []
  for (const id of list.ids) {
    const s = list.byId[id]
    if (s === undefined || !nativeOpenable(id, member, s.origin)) continue
    if (isHostTerminalSession(id, workspaces, list, opts.profileDir)) continue
    const archived = archivedIds.has(id)
    if (archived && !opts.archived) continue
    if (s.blank && id !== opts.selectedId) continue
    const title = s.displayTitle
    if (q !== '' && !title.toLowerCase().includes(q)) continue
    const dir = lastSegment(s.cwd)
    rows.push({ id, title, subtitle: dir === undefined ? 'dsh' : `dsh · ${dir}`, updatedAt: s.updatedAt, running: s.running, archived, pinned: pinnedIds.has(id) })
  }
  return rows.sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id))
}

export interface NativeSearchRow {
  readonly id: string
  readonly title: string
  readonly lastActivityAt: string
}

/**
 * 全局搜索的原生会话行（F038 FR-006 / #39；CODE-031）：与会话面「独立」列表**同一判定**——`nativeRowsOf` 的默认视图：
 * 只含通过成员会话判定的、**未归档**的、非空白的原生会话（成员 / 子代理 / 目录里刚出现、清单还没覆盖的 / 已归档的都不进搜索，
 * 与 Orkest 会话「默认不含已归档」对称）；清单未知时为空。
 */
export function nativeSearchRowsOf(list: NativeSessionList | undefined, workspaces: NativeWorkspaceSnapshot | undefined, member: MemberIds, profileDir?: string): readonly NativeSearchRow[] {
  return nativeRowsOf(list, workspaces, member, { archived: false, ...(profileDir === undefined ? {} : { profileDir }) }).map(r => ({ id: r.id, title: r.title, lastActivityAt: new Date(r.updatedAt).toISOString() }))
}
