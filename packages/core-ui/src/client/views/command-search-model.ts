/**
 * F038 T022（`FR-006` / `NFR-001` / `AC-006`；design §4 / §6）—— 全局搜索的纯模型：在已推送的任务 / 会话列表上检索
 * （不新增 Core 检索接口）。任务按标题与完整当前目标匹配、会话按标题；标题命中排在目标命中之前，同级按最近活动；
 * 结果上限 50；已归档默认不含（成员 / 子代理会话由调用方在传入前经成员清单判定剔除，静默失效 #39）。
 * F013（FR-003）：任务按编号命中（完整编号或带连字符的前缀，不区分大小写），排在标题命中之前；结果带编号。
 * @module @qiaozhi/orkest-core-ui/client/views/command-search-model
 */

export type SearchKind = 'task' | 'room' | 'native'
export type SearchMatch = 'key' | 'title' | 'goal'

export interface SearchTask { readonly taskId: string; readonly title: string; readonly goal: string; readonly lifecycle: string; readonly lastActivityAt: string; readonly key?: string; readonly projectId?: string; readonly projectTitle?: string }
export interface SearchRoom { readonly roomId: string; readonly title: string; readonly taskId?: string; readonly taskTitle?: string; readonly lastActivityAt: string; readonly archivedAt?: string; readonly taskLifecycle?: string; readonly projectId?: string; readonly projectTitle?: string }
export interface SearchNative { readonly id: string; readonly title: string; readonly lastActivityAt: string }

export interface SearchResult {
  readonly kind: SearchKind
  readonly id: string
  readonly title: string
  readonly matched: SearchMatch
  readonly at: string
  readonly subtitle?: string
  /** 会话结果所属任务（独立会话 / 原生会话没有）：打开时据此落到会话面的「任务」档（F038-CODE-030）。 */
  readonly taskId?: string
  /** 目标命中时命中处的片段（标题命中不带）：结果列表里让用户看见为什么命中（F038-CODE-021）。 */
  readonly snippet?: Snippet
  /** F013：任务编号（有才带；结果列表显示在标题前）。 */
  readonly key?: string
  /** F056-CODE-020：项目归属身份（区分同名任务/会话及支持跨范围临时访问）。 */
  readonly projectId?: string
  readonly projectTitle?: string
}

/** 命中片段：前文 / 命中词 / 后文（命中词原样大小写）。 */
export interface Snippet { readonly before: string; readonly hit: string; readonly after: string }

/** 片段两侧各留的字数。 */
export const SNIPPET_RADIUS = 24

/**
 * 命中处的片段：取命中那一行（目标可多行，命中常在第二行），两侧各留 `radius` 字，截断处补「…」。没有命中返回 undefined。
 */
export function snippetOf(text: string, query: string, radius = SNIPPET_RADIUS): Snippet | undefined {
  const q = query.trim().toLowerCase()
  if (q === '') return undefined
  for (const line of text.split('\n')) {
    const at = line.toLowerCase().indexOf(q)
    if (at < 0) continue
    const start = Math.max(0, at - radius)
    const end = Math.min(line.length, at + q.length + radius)
    return { before: `${start > 0 ? '…' : ''}${line.slice(start, at)}`, hit: line.slice(at, at + q.length), after: `${line.slice(at + q.length, end)}${end < line.length ? '…' : ''}` }
  }
  return undefined
}

/** 一个数据源（任务列表 / 会话列表）的状态：搜索弹层据此给 loading / error 三态（UX-002）。 */
export type SourceState = { readonly status: 'loading' } | { readonly status: 'ready' } | { readonly status: 'error'; readonly message: string }

export type SearchStatus =
  | { readonly kind: 'ready' }
  | { readonly kind: 'loading'; readonly text: string }
  | { readonly kind: 'error'; readonly text: string }

export const SEARCH_STATUS_COPY = { loading: '正在读取任务与会话…', errorPrefix: '读不到' } as const

/**
 * 弹层顶部的状态行：任一数据源读取失败 → 写明哪些读不到及原因（已读到的照常检索，带重试）；否则任一还在读 → 读取中；否则无状态行。
 * 空结果是「没有命中」还是「还没读到」靠它区分。
 */
export function searchStatusOf(input: { readonly tasks: SourceState; readonly rooms: SourceState }): SearchStatus {
  const failed = ([['任务', input.tasks], ['会话', input.rooms]] as const).flatMap(([name, s]) => (s.status === 'error' ? [`${name}（${s.message}）`] : []))
  if (failed.length > 0) return { kind: 'error', text: `${SEARCH_STATUS_COPY.errorPrefix}${failed.join('、')}` }
  if (input.tasks.status === 'loading' || input.rooms.status === 'loading') return { kind: 'loading', text: SEARCH_STATUS_COPY.loading }
  return { kind: 'ready' }
}

export interface SearchInput {
  readonly tasks: readonly SearchTask[]
  readonly rooms: readonly SearchRoom[]
  readonly native: readonly SearchNative[]
  readonly query: string
  readonly limit?: number
}

export const SEARCH_LIMIT = 50

const has = (text: string, q: string): boolean => text.toLowerCase().includes(q)
const RANK: Readonly<Record<SearchMatch, number>> = { key: 0, title: 1, goal: 2 }
const rank = (m: SearchMatch): number => RANK[m]
/** 编号命中：完整编号，或带连字符的前缀（「atl-1」命中 ATL-1、ATL-12；只输「atl」不按编号命中，免得所有任务都排到前面）。 */
const keyHit = (key: string | undefined, q: string): boolean => key !== undefined && (key.toLowerCase() === q || (q.includes('-') && key.toLowerCase().startsWith(q)))
const byRankThenRecent = (a: SearchResult, b: SearchResult): number => rank(a.matched) - rank(b.matched) || b.at.localeCompare(a.at) || a.id.localeCompare(b.id)

/** 检索任务（标题 / 目标）、Orkest 会话（标题）与原生会话（标题）；空查询返回空。 */
export function searchAll(input: SearchInput): readonly SearchResult[] {
  const q = input.query.trim().toLowerCase()
  if (q === '') return []
  const out: SearchResult[] = []
  for (const t of input.tasks) {
    if (t.lifecycle === 'archived') continue
    const matched: SearchMatch | undefined = keyHit(t.key, q) ? 'key' : has(t.title, q) ? 'title' : has(t.goal, q) ? 'goal' : undefined
    if (matched !== undefined) {
      const snippet = matched === 'goal' ? snippetOf(t.goal, q) : undefined
      out.push({
        kind: 'task', id: t.taskId, title: t.title, matched, at: t.lastActivityAt,
        ...(snippet === undefined ? {} : { snippet }),
        ...(t.key === undefined ? {} : { key: t.key }),
        ...(t.projectId === undefined ? {} : { projectId: t.projectId }),
        ...(t.projectTitle === undefined ? {} : { projectTitle: t.projectTitle }),
      })
    }
  }
  for (const r of input.rooms) {
    if (r.archivedAt !== undefined || r.taskLifecycle === 'archived') continue
    if (!has(r.title, q)) continue
    out.push({
      kind: 'room', id: r.roomId, title: r.title, matched: 'title', at: r.lastActivityAt,
      ...(r.taskId === undefined || r.taskTitle === undefined ? {} : { subtitle: `任务 · ${r.taskTitle}` }),
      ...(r.taskId === undefined ? {} : { taskId: r.taskId }),
      ...(r.projectId === undefined ? {} : { projectId: r.projectId }),
      ...(r.projectTitle === undefined ? {} : { projectTitle: r.projectTitle }),
    })
  }
  for (const n of input.native) {
    if (!has(n.title, q)) continue
    out.push({ kind: 'native', id: n.id, title: n.title, matched: 'title', at: n.lastActivityAt })
  }
  return out.sort(byRankThenRecent).slice(0, input.limit ?? SEARCH_LIMIT)
}

/** 打开会话类结果时交给会话面的跨面选中：任务里的会话带 `taskId`（落「任务」档），独立 / 原生不带（落「独立」档）。 */
export function pendingSelectOf(result: SearchResult): { readonly roomId: string; readonly taskId?: string } {
  return { roomId: result.id, ...(result.taskId === undefined ? {} : { taskId: result.taskId }) }
}
