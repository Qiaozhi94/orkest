/**
 * F046 改版 T026（spec FR-007 / FR-008 / NFR-001；design §1 / §2 / §4「弹窗登录」）——弹窗登录的登录终端会话。
 *
 * 在主机终端会话（专用工作区，`host-session.ts`）里自建一个**不显示**的登录终端：key 以 `orkest-login:`、contentId 以
 * `orkest-login://` 开头（右栏的视图推导永远取不到它，#52），`mount()` 后逐帧读输出（只进内存缓冲，交 `login-parse.ts` 解析）并
 * `acknowledge` 推进背压；可写且输出静止后写 `exec <登录命令>` + 回车；Claude 授权码经校验后写回一次；终端退出即关闭并重新检查一次。
 * 写入登录终端的只有：登录命令、授权码、取消时的 Ctrl+C。不跳转、不开右栏、不调 Remote、不碰 CLI 凭据文件；缓冲与解析结果不记日志。
 * @module @qiaozhi/orkest-core-ui/client/login-session
 */
import { Degrade, degradeReasonOf, ensureHostSession, hostSessionServicesOf, requireProfileDir, sleep, summary } from './host-session.ts'
import type { DegradeCase } from './host-session.ts'
import { loginFamilyOf, pastesCode, parseLoginOutput } from './login-parse.ts'
import type { LoginTerminalViewLike, NativeUiWorkspaceLike, NativeWorkspacesLike, WebTerminalsLike } from './views/threads/native-services.ts'
import { randomId } from './random-id.ts'

export type LoginPhase =
  | { readonly kind: 'starting' }
  | { readonly kind: 'awaiting-user'; readonly url: string; readonly code?: string; readonly needsCode: boolean; readonly codeRejected?: boolean }
  | { readonly kind: 'verifying' }
  | { readonly kind: 'done'; readonly ok: boolean; readonly reason?: string }
  | { readonly kind: 'failed'; readonly case: DegradeCase; readonly detail?: string }

export interface LoginSessionDeps {
  readonly uiWorkspace?: NativeUiWorkspaceLike
  readonly workspaces?: NativeWorkspacesLike
  readonly webTerminals?: WebTerminalsLike
  readonly profileDir?: string
  /** 登录终端结束后重新检查一次（同 FR-004）；返回该执行器是否已登录（读不到为 undefined）。F050：传本次登录的执行器 id，只查它。 */
  readonly recheck: (executorId?: string) => Promise<{ readonly signedIn: boolean } | undefined>
  readonly timing?: { readonly writableTimeoutMs?: number; readonly quietMs?: number; readonly outputCapMs?: number; readonly urlTimeoutMs?: number; readonly pollMs?: number }
}

export interface LoginSession {
  readonly state: { getSnapshot(): LoginPhase; subscribe(listener: () => void): () => void }
  submitCode(code: string): 'ok' | 'invalid-input' | 'not-waiting'
  /** 立即取消登录，宿主释放已建的终端后完成。 */
  cancel(): void | Promise<void>
}

export const LOGIN_KEY_PREFIX = 'orkest-login:'
export const LOGIN_CONTENT_PREFIX = 'orkest-login://'
const BUFFER_LIMIT = 64 * 1024
const CTRL_C = String.fromCharCode(3)

/** FR-008：授权码 `trim()` 后 1–512 字符、不含任何控制字符。 */
export function validAuthCode(code: string): string | undefined {
  const v = code.trim()
  return v.length >= 1 && v.length <= 512 && !/\p{Cc}/u.test(v) ? v : undefined
}

const log = (step: string): void => { console.info(`[orkest] login-dialog: ${step}`) }

export function startLoginSession({ executorId, command, deps }: { readonly executorId: string; readonly command: string; readonly deps: LoginSessionDeps }): LoginSession {
  // outputCap 比兜底路径短（1.5 s）：登录终端不显示，提示符画在命令前后无所谓；新建终端的提示符常已在快照里、没有后续 output 帧（实测），等满 5 s 会让 SC-003 超时
  const t = { writable: 10_000, quiet: 300, outputCap: 1500, url: 20_000, poll: 50, ...pick(deps.timing) }
  let phase: LoginPhase = { kind: 'starting' }
  const listeners = new Set<() => void>()
  const set = (next: LoginPhase): void => { phase = next; for (const l of listeners) l() }
  let buffer = ''
  let submittedAt: number | undefined
  let view: LoginTerminalViewLike | undefined
  /** 已滑出缓冲的字节数：授权码提交位置记绝对偏移（F046-CODE-004）。 */
  let dropped = 0
  let offPageHide: (() => void) | undefined
  let shownUrl: string | undefined
  let finish: (() => void) | undefined
  let closing: Promise<void> | undefined
  let ended = false
  const id = randomId()
  const key = `${LOGIN_KEY_PREFIX}${id}`
  const contentId = `${LOGIN_CONTENT_PREFIX}${id}`

  const close = (): void => {
    if (ended) return
    ended = true
    offPageHide?.()
    finish?.()
  }

  const run = async (): Promise<void> => {
    try {
      const terminals = deps.webTerminals
      if (terminals === undefined) throw new Degrade('terminal-plugin-off')
      const services = hostSessionServicesOf(deps.uiWorkspace, deps.workspaces)
      const profileDir = requireProfileDir(deps.profileDir)
      log('ensure session')
      const sessionId = await ensureHostSession(services, profileDir)
      if (ended) return
      // 视图实参只传三个：Orkest 自取的 key / contentId，不带 terminalId（新建）——右栏推导永远取不到它（#52）
      const v = terminals.view(sessionId, key, contentId)
      view = v
      const unmount = v.mount()
      let lastRevision: number | undefined
      let lastOutputAt = 0
      let sawOutput = false
      const pump = (): void => {
        const s = v.state.getSnapshot()
        const r = s.render
        if (r !== undefined && r.revision !== lastRevision) {
          lastRevision = r.revision
          const chunk = r.frame.type === 'output' ? r.frame.data : r.frame.screen
          const next = buffer + chunk
          dropped += Math.max(0, next.length - BUFFER_LIMIT)
          buffer = next.slice(-BUFFER_LIMIT)
          lastOutputAt = Date.now()
          if (r.frame.type === 'output') sawOutput = true
          v.acknowledge(r.revision)
          onOutput()
        }
        // 上游 WebTerminalInfo.state：exited / failed 都表示登录终端已结束
        if (s.info?.state === 'exited' || s.info?.state === 'failed') void onExit()
      }
      const off = v.state.subscribe(pump)
      finish = () => {
        off()
        try { unmount() } catch { /* 视图已回收 */ }
        try { terminals.close?.(sessionId, key, contentId) } catch { /* 关闭失败不影响弹窗结论 */ }
        // 服务先保存关闭意图并发起关闭。视图的幂等 close 可等待同一次宿主清理。
        closing = v.close()
        void closing.catch(() => { log('terminal close failed') })
        log('close requested')
      }
      pump()
      // 等可写（同时看 issue / phase）
      const start = Date.now()
      for (;;) {
        if (ended) return
        const s = v.state.getSnapshot()
        if (s.issue === 'terminalLimit') throw new Degrade('terminal-limit')
        if (s.issue !== undefined || s.phase === 'failed') throw new Degrade('terminal-failed', s.issue ?? s.phase)
        if (s.writable) break
        if (Date.now() - start >= t.writable) throw new Degrade('not-writable')
        await sleep(t.poll)
      }
      // 等提示符：首个 output 帧之后静止 quiet，至多 outputCap
      const capStart = Date.now()
      while (Date.now() - capStart < t.outputCap && !(sawOutput && Date.now() - lastOutputAt >= t.quiet)) {
        if (ended) return
        await sleep(Math.min(t.poll, 25))
      }
      if (ended) return
      dropped += buffer.length
      buffer = ''
      log('run login command')
      v.write(`exec ${command.replace(/[\r\n]/gu, '')}\r`)
      const urlStart = Date.now()
      while (phase.kind === 'starting') {
        if (ended) return
        if (Date.now() - urlStart >= t.url) throw new Degrade('login-no-url')
        await sleep(t.poll)
      }
    } catch (e) {
      const d = e instanceof Degrade ? e : new Degrade('terminal-failed', summary(e))
      log(`failed ${d.c}`)
      close()
      set({ kind: 'failed', case: d.c, ...(d.detail === '' ? {} : { detail: d.detail }) })
    }
  }

  const onOutput = (): void => {
    if (ended) return
    const parsed = parseLoginOutput(executorId, buffer)
    if (phase.kind === 'starting' && parsed.url !== undefined && (loginFamilyOf(executorId) !== 'codex' || parsed.code !== undefined) && (!pastesCode(executorId) || parsed.needsCode)) {
      log('awaiting user')
      shownUrl = parsed.url
      set({ kind: 'awaiting-user', url: parsed.url, ...(parsed.code === undefined ? {} : { code: parsed.code }), needsCode: parsed.needsCode })
      return
    }
    if (phase.kind === 'verifying' && submittedAt !== undefined && parseLoginOutput(executorId, buffer.slice(Math.max(0, submittedAt - dropped))).invalidCode) {
      submittedAt = undefined
      // 网址取首次显示的那个（缓冲可能已滑出，F046-CODE-004）
      if (shownUrl !== undefined) set({ kind: 'awaiting-user', url: shownUrl, needsCode: true, codeRejected: true })
    }
  }

  const onExit = async (): Promise<void> => {
    if (ended) return
    const lastLine = parseLoginOutput(executorId, buffer).lastLine
    close()
    set({ kind: 'verifying' })
    log('exited, recheck')
    const result = await deps.recheck(executorId).catch(() => undefined)
    const ok = result?.signedIn === true
    set({ kind: 'done', ok, ...(ok || lastLine === undefined ? {} : { reason: lastLine.slice(0, 200) }) })
  }

  // F046-CODE-001：页面刷新 / 关标签页时 React 不卸载组件，挂 pagehide 即取消（上游 close 先持久化关闭意图，下次加载补关）
  const g = globalThis as { addEventListener?: (t: string, l: () => void) => void; removeEventListener?: (t: string, l: () => void) => void }
  const onPageHide = (): void => { session.cancel() }
  g.addEventListener?.('pagehide', onPageHide)
  offPageHide = () => { g.removeEventListener?.('pagehide', onPageHide) }
  void run()
  const session: LoginSession = {
    state: { getSnapshot: () => phase, subscribe: l => { listeners.add(l); return () => { listeners.delete(l) } } },
    submitCode(code) {
      if (phase.kind !== 'awaiting-user' || !phase.needsCode || view === undefined || ended) return 'not-waiting'
      const v = validAuthCode(code)
      if (v === undefined) return 'invalid-input'
      submittedAt = dropped + buffer.length
      view.write(`${v}\r`)
      set({ kind: 'verifying' })
      return 'ok'
    },
    cancel() {
      if (!ended) {
        try { view?.write(CTRL_C) } catch { /* 终端已结束 */ }
        close()
        log('cancelled')
      }
      return closing
    },
  }
  return session
}

export { degradeReasonOf }

function pick(t: LoginSessionDeps['timing']): Partial<Record<'writable' | 'quiet' | 'outputCap' | 'url' | 'poll', number>> {
  const out: Partial<Record<'writable' | 'quiet' | 'outputCap' | 'url' | 'poll', number>> = {}
  if (t?.writableTimeoutMs !== undefined) out.writable = t.writableTimeoutMs
  if (t?.quietMs !== undefined) out.quiet = t.quietMs
  if (t?.outputCapMs !== undefined) out.outputCap = t.outputCapMs
  if (t?.urlTimeoutMs !== undefined) out.url = t.urlTimeoutMs
  if (t?.pollMs !== undefined) out.poll = t.pollMs
  return out
}
