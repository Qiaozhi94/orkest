/**
 * F046 T007（spec FR-006；design §2 DQ-002）——主机终端专用工作区的路径规则与「是否专用工作区会话」判定。规则只此一处定义：
 * 会话面列表、全局搜索与测试共用；F044（Dart）按同一规则自行实现并由 F044 T046 对照夹具。纯函数，无 `apply`。
 * @module @qiaozhi/orkest-core-ui/client/host-terminal-workspace
 */

/** 专用工作区在 profile 目录下的相对路径段（与 F043 草稿目录 `orkest/scratch` 同一层）。 */
export const HOST_TERMINAL_SEGMENTS = ['orkest', 'host-terminal'] as const

/** `<profileDir>/orkest/host-terminal`；`profileDir` 末尾的 `/` 不重复。 */
export function hostTerminalPathOf(profileDir: string): string {
  return [profileDir.replace(/\/+$/u, ''), ...HOST_TERMINAL_SEGMENTS].join('/')
}

interface WorkspaceItemLike { readonly path: string; readonly sessionIds: readonly string[] }

const trimSlash = (p: string): string => p.replace(/\/+$/u, '')

/**
 * 该会话是否属于专用工作区：它所在工作区（`workspaces.list` 快照的 `items[].sessionIds`）的 `path` 等于 {@link hostTerminalPathOf}；
 * 工作区快照里查不到归属（如已归档）时按会话摘要的 `cwd` 判。路径比较去掉末尾 `/`，其余逐字相等。
 * `profileDir` 缺省（Core 没报）时恒为 false——读不到 profile 目录就不会建专用工作区（FR-005）。
 */
export function isHostTerminalSession(
  sessionId: string,
  workspaces: { readonly items: readonly WorkspaceItemLike[] } | undefined,
  sessions: { readonly byId: Readonly<Record<string, { readonly cwd?: string } | undefined>> } | undefined,
  profileDir: string | undefined,
): boolean {
  if (profileDir === undefined) return false
  const path = hostTerminalPathOf(profileDir)
  const owner = workspaces?.items.find(w => w.sessionIds.includes(sessionId))
  if (owner !== undefined) return trimSlash(owner.path) === path
  const cwd = sessions?.byId[sessionId]?.cwd
  return cwd !== undefined && trimSlash(cwd) === path
}
