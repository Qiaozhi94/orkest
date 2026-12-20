/**
 * F011（FR-012）—— 会话面 dsh 分类用到的 dsh 客户端服务（经可选注入拿到；结构类型，不为此引入上游类型包）：
 * `sessions`（列表、retain、按会话执行动作）、`workspaces`（列表与归档集合、归档 / 恢复）、`uiWorkspace`（置顶、兜底「在 dsh 会话页打开」）。
 * 会话面不新建原生会话（BUG-20261025001）。F046（spec §7、Q-001）只为「在终端登录」在专用工作区用 `connectWorkspace` / `workspaces.create` /
 * `createDirectory` / `listDirectory`，以及右侧栏 `sidebarRight` 与网页终端 `webTerminals`；那些会话不进会话面（FR-006）。
 * 全部缺席时 dsh 分类给缺失态，「在终端登录」按 FR-005 降级（静默失效 #3：不靠 fallback）。
 * @module @qiaozhi/orkest-core-ui/client/views/threads/native-services
 */
import type { NativeSessionList, NativeWorkspaceSnapshot } from './native-model.ts'

export interface Snapshot<T> {
  getSnapshot(): T
  subscribe(listener: () => void): () => void
}

export interface NativeSessionRef { release(): void }

export interface NativeSessionsLike {
  readonly list: Snapshot<NativeSessionList>
  retain(sessionId: string, options: { readonly source: string }): NativeSessionRef
  /** 上游 `sessions.using`：临时持有并在回调里对会话执行一次动作（重命名用）。 */
  using?<R>(sessionId: string, options: { readonly source: string }, fn: (ref: { readonly binding: { readonly session: { rename(title: string): Promise<unknown> } } }) => Promise<R>): Promise<{ readonly ok: boolean; readonly error?: { readonly message: string } }>
}

export interface NativeWorkspacesLike {
  readonly list: Snapshot<NativeWorkspaceSnapshot>
  /** 会话正在运行时上游拒绝（`workspace/session-active`）；`stopActivity` 让宿主先停掉它的活动再归档。 */
  archiveSession(sessionId: string, options?: { readonly stopActivity?: boolean }): Promise<void>
  unarchiveSession(sessionId: string): Promise<void>
  /** F046：登记专用工作区（目录不存在时上游报 `workspace/invalid-path`）。 */
  create?(input: { readonly path: string }): Promise<{ readonly workspaceId: string }>
}

export interface NativeUiWorkspaceLike {
  /** 兜底入口：切到 dsh 会话页打开（会切走 Orkest 面板）。 */
  openSession(sessionId: string): void
  /** F038（IR-001；T001 探针实测）：原生会话置顶 / 取消置顶（上游 `ui-workspace` 的 `pinSession` / `unpinSession`，返回 void；已归档会话被拒。缺省 = 该版本无此能力，置顶按钮置灰）。 */
  pinSession?(sessionId: string): Promise<void>
  unpinSession?(sessionId: string): Promise<void>
  /** F046：复用该工作区未归档的空白会话，否则新建；返回会话 id。 */
  connectWorkspace?(workspaceId: string): Promise<string>
  /** F046：列一级 Host 目录（不存在与无权限都抛 `directory-unreadable`，不以抛错判「不在」）。 */
  listDirectory?(path?: string): Promise<{ readonly path: string; readonly entries: readonly { readonly name: string; readonly path: string }[] }>
  /** F046：在已存在的父目录下建一级子目录，返回绝对路径。 */
  createDirectory?(path: string, name: string): Promise<string>
}

/** F046：右侧栏 tab 记录（上游 `TabRecord` 的最小面）。 */
export interface SidebarTabLike { readonly id: string; readonly kind: string }

/** F046：dsh `ui-sidebar-right` 的最小面（design §4）。 */
export interface SidebarRightLike {
  readonly mounted: Snapshot<string | undefined>
  openTab(kind: string, options?: { readonly preferNewPane?: boolean }): void
  tabsIn(sessionId: string): readonly SidebarTabLike[]
  readonly tabDomain: { occurrence(sessionId: string, tab: { readonly id: string }): { readonly navigation: Snapshot<{ readonly address: string; readonly params?: unknown }> } }
}

/** F046：终端视图状态——只读这五个字段（NFR-001 / #52：不读帧数据与屏幕内容）。 */
export interface TerminalViewStateLike {
  readonly phase: string
  readonly writable: boolean
  readonly issue?: string
  readonly render?: { readonly revision: number; readonly frame: { readonly type: string } }
}

export interface TerminalViewLike {
  readonly state: Snapshot<TerminalViewStateLike>
  write(data: string): void
}

/**
 * F046 弹窗登录（F046-CODE-003）：登录终端在 `TerminalViewLike` 之外用到的上游成员——`mount()` / `acknowledge()`、
 * `info.state`、帧的 `data` / `screen`（upstream-contract 锁定）。只给 Orkest 自建的登录终端用，右栏视图仍按 `TerminalViewLike` 只读五个字段（#52）。
 */
export interface LoginTerminalStateLike extends TerminalViewStateLike {
  readonly info?: { readonly state: 'running' | 'exited' | 'failed' }
  readonly render?: { readonly revision: number; readonly frame: { readonly type: 'snapshot'; readonly screen: string } | { readonly type: 'output'; readonly data: string } }
}

export interface LoginTerminalViewLike {
  readonly state: Snapshot<LoginTerminalStateLike>
  write(data: string): void
  mount(): () => void
  acknowledge(revision: number): void
  /** 与服务层发起的关闭共用一次操作，宿主释放终端后完成。 */
  close(): Promise<void>
}

/** F046：dsh `terminal-controller` 客户端服务的最小面；视图按与 `ui-sidebar-terminal` 相同的推导取（#52）。 */
export interface WebTerminalsLike {
  /** 上游返回同一个 `TerminalView`；右栏兜底路径只当 `TerminalViewLike` 用（只读五个字段，#52）。 */
  view(sessionId: string, key: string, contentId: string, terminalId?: string, shellPath?: string): LoginTerminalViewLike
  /** F046 弹窗登录：关闭 Orkest 自建的登录终端（上游先持久化关闭意图，页面卸载来不及发出时下次加载补关）。 */
  close?(sessionId: string, key: string, contentId: string): void
}

export interface NativeServices {
  readonly sessions?: NativeSessionsLike
  readonly workspaces?: NativeWorkspacesLike
  readonly uiWorkspace?: NativeUiWorkspaceLike
  /** F046：可选注入；缺席时「在终端登录」降级（`terminal-plugin-off`）。 */
  readonly sidebarRight?: SidebarRightLike
  readonly webTerminals?: WebTerminalsLike
}

/** 会话面持有原生会话时的 retain 来源标签（上游 `SessionReferenceSourceMap` 只是类型层约束）。 */
export const NATIVE_RETAIN_SOURCE = 'orkestThreads'
