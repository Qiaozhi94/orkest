/**
 * F046（spec FR-002 / FR-005 / FR-007；design §4 / §7）——两条登录路径共用的专用会话解析与降级原因：
 * 确保专用目录与工作区（§4 目录 × 登记四种状态）→ `connectWorkspace` 复用或新建空白会话。
 * 「改用终端」兜底路径（`host-terminal.ts`）与弹窗登录（`login-session.ts`）都从这里拿会话；原因文案只经 {@link degradeReasonOf}。
 * @module @qiaozhi/orkest-core-ui/client/host-session
 */
import { HOST_TERMINAL_SEGMENTS, hostTerminalPathOf } from './host-terminal-workspace.ts'
import type { NativeUiWorkspaceLike, NativeWorkspacesLike } from './views/threads/native-services.ts'

export type DegradeCase =
  | 'terminal-plugin-off' | 'workspace-service-off' | 'profile-dir-unknown' | 'workspace-failed' | 'session-failed'
  | 'sidebar-not-mounted' | 'terminal-limit' | 'terminal-failed' | 'not-writable' | 'login-no-url'

/** design §7「原因文案」列（`<…>` 由 `detail` 填）。 */
const REASONS: Readonly<Record<DegradeCase, (detail: string) => string>> = {
  'terminal-plugin-off': () => 'dsh 终端插件未启用',
  'workspace-service-off': () => 'dsh 工作区服务不可用',
  'profile-dir-unknown': () => '读不到 Orkest 的 profile 目录',
  'workspace-failed': d => `建不了专用工作区（${d}）`,
  'session-failed': d => `建不了终端会话（${d}）`,
  'sidebar-not-mounted': () => '终端会话页没有打开',
  'terminal-limit': () => '主机终端会话已开满 8 个终端，请在该会话页的右栏关闭不用的终端后重试',
  'terminal-failed': d => `终端起不来（${d}）`,
  'not-writable': () => '终端 10 秒内没有就绪',
  'login-no-url': () => '20 秒内没有拿到授权网址',
}

/** 界面原因（降级区、焦点标记带回的降级、登录弹窗都只经它，design §7 原因文案的唯一出口）；不认识的情形按「终端起不来」。 */
export function degradeReasonOf(c: string, detail = ''): string {
  const reason = (REASONS as Readonly<Record<string, ((d: string) => string) | undefined>>)[c] ?? REASONS['terminal-failed']
  return `终端不可用：${reason(detail)}`
}

export class Degrade extends Error {
  readonly c: DegradeCase
  readonly detail: string
  constructor(c: DegradeCase, detail = '') { super(c); this.c = c; this.detail = detail }
}

export const summary = (e: unknown): string => { const m = e instanceof Error ? e.message : String(e); return m.length > 120 ? `${m.slice(0, 117)}…` : m }
export const sleep = (ms: number): Promise<void> => new Promise(resolve => { setTimeout(resolve, ms) })

/**
 * §4：从必然存在的 `profileDir` 起逐级按上一级条目判断，缺哪级从哪级建；任一级抛错记 `workspace-failed`。
 * BUG-20261127001：列目录与建目录之间这一级可能被别处先建出（建目录报已存在）——建失败后再列一次，在了就照常往下走。
 */
async function ensureDirectory(ui: Required<Pick<NativeUiWorkspaceLike, 'listDirectory' | 'createDirectory'>>, profileDir: string): Promise<void> {
  let parent = profileDir.replace(/\/+$/u, '') || '/'
  let missing = false
  const has = async (dir: string, name: string): Promise<boolean> => (await ui.listDirectory(dir)).entries.some(e => e.name === name)
  for (const name of HOST_TERMINAL_SEGMENTS) {
    const joined = `${parent === '/' ? '' : parent}/${name}`
    try {
      if (!missing) missing = !(await has(parent, name))
      parent = missing ? await ui.createDirectory(parent, name) : joined
    } catch (e) {
      if (!missing || !(await has(parent, name).catch(() => false))) throw new Degrade('workspace-failed', summary(e))
      parent = joined
      missing = false
    }
  }
}

async function ensureWorkspace(workspaces: Required<Pick<NativeWorkspacesLike, 'list' | 'create'>>, path: string): Promise<string> {
  const found = workspaces.list.getSnapshot().items.find(w => w.path === path)
  if (found !== undefined) return found.workspaceId
  try { return (await workspaces.create({ path })).workspaceId } catch (e) { throw new Degrade('workspace-failed', summary(e)) }
}

/** 工作区服务齐备（缺任一即 `workspace-service-off`，在任何副作用之前判定）。 */
export type HostSessionServices = { readonly uiWorkspace: Required<Pick<NativeUiWorkspaceLike, 'connectWorkspace' | 'listDirectory' | 'createDirectory'>> & NativeUiWorkspaceLike; readonly workspaces: Required<Pick<NativeWorkspacesLike, 'create'>> & NativeWorkspacesLike }

export function hostSessionServicesOf(ui: NativeUiWorkspaceLike | undefined, workspaces: NativeWorkspacesLike | undefined): HostSessionServices {
  if (ui?.connectWorkspace === undefined || ui.listDirectory === undefined || ui.createDirectory === undefined || workspaces?.create === undefined) throw new Degrade('workspace-service-off')
  return { uiWorkspace: ui as HostSessionServices['uiWorkspace'], workspaces: workspaces as HostSessionServices['workspaces'] }
}

export function requireProfileDir(profileDir: string | undefined): string {
  if (profileDir === undefined || profileDir === '') throw new Degrade('profile-dir-unknown')
  return profileDir
}

/** 专用目录与工作区补齐后 `connectWorkspace`，返回主机终端会话 id。 */
export async function ensureHostSession({ uiWorkspace: ui, workspaces }: HostSessionServices, profileDir: string): Promise<string> {
  await ensureDirectory({ listDirectory: ui.listDirectory.bind(ui), createDirectory: ui.createDirectory.bind(ui) }, profileDir)
  const workspaceId = await ensureWorkspace({ list: workspaces.list, create: workspaces.create.bind(workspaces) }, hostTerminalPathOf(profileDir))
  try { return await ui.connectWorkspace(workspaceId) } catch (e) { throw new Degrade('session-failed', summary(e)) }
}
