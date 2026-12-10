/**
 * F046 T004 / T005（spec FR-002 / FR-003 / FR-005 / NFR-001 / NFR-003；design §1 / §4 / §5 / §7）——打开主机终端并预填登录命令。
 *
 * 主链：确保专用目录与工作区（§4 四种状态）→ `connectWorkspace` 复用 / 新建空白会话 → 写运行时焦点标记 → 解除竖栏启动期回选守卫、
 * 取消归档回选 → `openSession` → 等右栏挂载在该会话 → 开终端 tab → **按与 `ui-sidebar-terminal` 相同的推导取视图**（#52）→
 * 等可写 → 等快照之后第一帧 output 再静止 → 写一次命令（不含回车换行）。任一步失败按 §7 降级表返回；用户自行切走记 `interrupted`。
 *
 * 只消费注入的 dsh 客户端服务：不拉起进程、不调 Remote、不读终端帧数据与屏幕内容（只读 `writable` / `phase` / `issue` /
 * `render.revision` / `render.frame.type`），不碰任何 CLI 凭据。
 * @module @qiaozhi/orkest-core-ui/client/host-terminal
 */
import { Degrade, ensureHostSession, hostSessionServicesOf, requireProfileDir, sleep, summary } from './host-session.ts'
import type { DegradeCase } from './host-session.ts'
import type { RuntimeFocusMark } from './runtime-focus.ts'
import type { NativeUiWorkspaceLike, NativeWorkspacesLike, SidebarRightLike, TerminalViewLike, WebTerminalsLike } from './views/threads/native-services.ts'

export { degradeReasonOf } from './host-session.ts'
export type { DegradeCase } from './host-session.ts'

export type OpenOutcome =
  | { readonly kind: 'opened' }
  | { readonly kind: 'degraded'; readonly case: DegradeCase; readonly stage: 'before-jump' | 'after-jump'; readonly detail?: string }
  | { readonly kind: 'interrupted' }

export interface HostTerminalTiming {
  readonly mountTimeoutMs?: number
  readonly writableTimeoutMs?: number
  readonly quietMs?: number
  readonly outputCapMs?: number
  readonly pollMs?: number
}

export interface HostTerminalDeps {
  readonly uiWorkspace?: NativeUiWorkspaceLike
  readonly workspaces?: NativeWorkspacesLike
  readonly sidebarRight?: SidebarRightLike
  readonly webTerminals?: WebTerminalsLike
  readonly profileDir?: string
  /** 竖栏启动期回选守卫的 `userSelected()`（BUG-20261007004）。 */
  readonly releaseRailGuard: () => void
  /** 归档回选的 `cancel()`（F011-CODE-012）。 */
  readonly cancelArchiveKeeper: () => void
  readonly writeFocus: (mark: RuntimeFocusMark) => void
  /** 跳转前降级时清掉已写的焦点标记（F046-CODE-006；缺省不清）。 */
  readonly clearFocus?: () => void
  /** 跳转后失败：切回 Orkest 运行时面（焦点标记已写好降级）。 */
  readonly returnToRuntime: () => void
  /** Orkest 面板此刻是否被选中（等待期间用户切回 Orkest 即视为切走）；缺省不判。 */
  readonly orkestActive?: () => boolean
  readonly timing?: HostTerminalTiming
}

export interface OpenLoginTerminalInput {
  readonly executorId: string
  readonly command: string
  readonly deps: HostTerminalDeps
}

/** 步骤日志只带步骤名与降级种类（#52：不含网址 / 码 / 终端内容）；e2e `login-terminal.spec.ts` AC-005 以结局行（prefilled / interrupted / degraded <case>）判定每次打开（BUG-20261202001），改文案须同步。 */
const log = (step: string): void => { console.info(`[orkest] login-terminal: ${step}`) }

class Interrupted extends Error {}

/** 按与 `ui-sidebar-terminal` 完全相同的推导取视图（design §4；#52）：推导不一致会另建接入、右栏终端静默变只读。 */
function viewOf(sidebar: SidebarRightLike, terminals: WebTerminalsLike, sessionId: string, key: string): TerminalViewLike {
  const nav = sidebar.tabDomain.occurrence(sessionId, { id: key }).navigation.getSnapshot()
  const params = nav.params as { readonly terminalId?: string; readonly shellPath?: string } | undefined
  const terminalId = params !== undefined && 'terminalId' in params ? params.terminalId : undefined
  const shellPath = params !== undefined && 'shellPath' in params ? params.shellPath : undefined
  return terminals.view(sessionId, key, nav.address, terminalId, shellPath)
}

export async function openLoginTerminal({ executorId, command, deps }: OpenLoginTerminalInput): Promise<OpenOutcome> {
  const t = { mount: 5000, writable: 10_000, quiet: 300, outputCap: 5000, poll: 50, ...stripUndefined(deps.timing) }
  const text = command.replace(/[\r\n]/gu, '') // #52：写入终端的字节恒为单行命令文本
  const { uiWorkspace: ui, workspaces, sidebarRight: sidebar, webTerminals: terminals } = deps
  let jumped = false
  let sessionId = ''
  /** 右栏挂到该会话之后：`mounted` 变成别的会话或 `undefined`（选回 Orkest 面板时右栏卸载）= 用户自行切走（design §5）。 */
  const stillHere = (): void => {
    if (sidebar?.mounted.getSnapshot() !== sessionId || deps.orkestActive?.() === true) throw new Interrupted()
  }
  const waitFor = async <T>(ms: number, probe: () => T | undefined): Promise<T | undefined> => {
    const start = Date.now()
    for (;;) {
      const v = probe()
      if (v !== undefined) return v
      if (Date.now() - start >= ms) return undefined
      await sleep(t.poll)
    }
  }
  try {
    if (sidebar === undefined || terminals === undefined) throw new Degrade('terminal-plugin-off')
    const services = hostSessionServicesOf(ui, workspaces)
    const profileDir = requireProfileDir(deps.profileDir)
    log('ensure workspace')
    sessionId = await ensureHostSession(services, profileDir)
    log('open session')
    // design §5「跳转前」：写焦点标记（运行时面随 Orkest 面板卸下，下次挂载时取用）、解除竖栏启动期回选守卫与归档回选。
    deps.writeFocus({ executorId, recheck: true })
    deps.releaseRailGuard()
    deps.cancelArchiveKeeper()
    try { services.uiWorkspace.openSession(sessionId) } catch (e) { deps.clearFocus?.(); throw new Degrade('session-failed', summary(e)) }
    jumped = true
    const mounted = await waitFor(t.mount, () => sidebar.mounted.getSnapshot() === sessionId ? true : undefined)
    if (mounted === undefined) { if (deps.orkestActive?.() === true) throw new Interrupted(); throw new Degrade('sidebar-not-mounted') }
    log('open terminal tab')
    const before = new Set(sidebar.tabsIn(sessionId).map(tab => tab.id))
    try { sidebar.openTab('terminal', { preferNewPane: true }) } catch (e) { throw new Degrade('terminal-failed', summary(e)) }
    const tab = await waitFor(t.mount, () => { stillHere(); return sidebar.tabsIn(sessionId).find(x => x.kind === 'terminal' && !before.has(x.id)) })
    if (tab === undefined) throw new Degrade('terminal-failed', '没有新开终端')
    const view = viewOf(sidebar, terminals, sessionId, tab.id)
    log('wait writable')
    const writable = await waitFor(t.writable, () => {
      stillHere()
      const s = view.state.getSnapshot()
      if (s.issue === 'terminalLimit') throw new Degrade('terminal-limit')
      if (s.issue !== undefined || s.phase === 'failed') throw new Degrade('terminal-failed', s.issue ?? s.phase)
      return s.writable ? true : undefined
    })
    if (writable === undefined) throw new Degrade('not-writable')
    // §4 写入时机：快照之后第一帧 output 再静止 quietMs；自可写起至多 outputCapMs，到上限仍未见 output 即写。
    log('wait prompt')
    const capStart = Date.now()
    let sawOutput = false
    let last = view.state.getSnapshot().render?.revision
    let lastChange = Date.now()
    while (Date.now() - capStart < t.outputCap) {
      await sleep(Math.min(t.poll, 25))
      stillHere()
      const render = view.state.getSnapshot().render
      if (render?.revision !== last) { last = render?.revision; lastChange = Date.now(); if (render?.frame.type === 'output') sawOutput = true }
      if (sawOutput && Date.now() - lastChange >= t.quiet) break
    }
    stillHere()
    if (!view.state.getSnapshot().writable) throw new Degrade('not-writable')
    view.write(text)
    log('prefilled')
    return { kind: 'opened' }
  } catch (e) {
    if (e instanceof Interrupted) {
      log('interrupted')
      deps.writeFocus({ executorId, recheck: true, notice: 'interrupted' })
      return { kind: 'interrupted' }
    }
    const d = e instanceof Degrade ? e : new Degrade('terminal-failed', summary(e))
    const detail = d.detail === '' ? {} : { detail: d.detail }
    log(`degraded ${d.c}`)
    if (!jumped) return { kind: 'degraded', case: d.c, stage: 'before-jump', ...detail }
    deps.writeFocus({ executorId, recheck: true, notice: { case: d.c, ...detail } })
    deps.returnToRuntime()
    return { kind: 'degraded', case: d.c, stage: 'after-jump', ...detail }
  }
}

function stripUndefined(timing: HostTerminalTiming | undefined): Partial<Record<'mount' | 'writable' | 'quiet' | 'outputCap' | 'poll', number>> {
  const out: Partial<Record<'mount' | 'writable' | 'quiet' | 'outputCap' | 'poll', number>> = {}
  if (timing?.mountTimeoutMs !== undefined) out.mount = timing.mountTimeoutMs
  if (timing?.writableTimeoutMs !== undefined) out.writable = timing.writableTimeoutMs
  if (timing?.quietMs !== undefined) out.quiet = timing.quietMs
  if (timing?.outputCapMs !== undefined) out.outputCap = timing.outputCapMs
  if (timing?.pollMs !== undefined) out.poll = timing.pollMs
  return out
}
