/**
 * F046 改版（弹窗登录，用户 2026-11-22）T926 / T927 [TEST] 支架：两家 CLI 登录输出样本与登录终端替身。
 * 验收轨只依据 spec FR-007 / FR-008 / NFR-001、design §4「弹窗登录」/ §7 改版降级与探针 `spikes/host-terminal-probe/`
 * （`evidence/headless-login.json` 的打码形状），不读 F046 改版的产品文件。
 *
 * 样本：照探针 H2 / H3 实测输出的段落与措辞重建（码与查询串换成假的；加上 CLI 常见的 SGR 着色与 CRLF，并在网址中间切块），
 * 模拟「累积的原始输出」。替身复用 `host-terminal-support.ts` 的 `createWorld`（目录 × 登记、`connectWorkspace` 等），只把
 * `webTerminals` 换成登录终端替身：
 * - `view(sessionId, key, contentId)` 之后**必须 `mount()`** 才开始（探针 H1：不 mount 停在 `creating`）；
 * - 帧有背压：上一帧的 `revision` 被 `acknowledge` 之后才吐下一帧（与真实视图模型同向）；snapshot 帧带 `screen`，output 帧带 `data`；
 * - 写入 `exec …\r` 后按脚本吐 CLI 输出；写入授权码（以 `\r` 结尾）按 `onCode` 回应；写入 `\x03` 后 CLI 退出；
 * - 退出 = `state.info.state = 'exited'`、`writable = false`（排在已排队的帧之后生效）；
 * - 记下 view / mount / unmount / acknowledge / write / close 与卸载时仍挂着的订阅数。
 */
import { createWorld } from './host-terminal-support.ts'
import type { World, WorldOptions } from './host-terminal-support.ts'

const E = String.fromCharCode(27)

export const CODEX_COMMAND = "'/opt/cli bin/codex' login --device-auth"
export const CLAUDE_COMMAND = "'/opt/cli bin/claude' auth login"

export const CODEX_URL = 'https://auth.openai.com/codex/device'
export const CODEX_CODE = 'Q7KD-3MZPX'
export const CODEX_LAST_LINE = 'Continue only if you started this login in Codex. If a website or another person gave you this code, cancel.'

export const CLAUDE_URL = 'https://claude.com/cai/oauth/authorize?code=true&client_id=9d1c250a-e61b-44d9-88ed-5944d1962f5e&response_type=code'
  + '&redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback&scope=org%3Acreate_api_key+user%3Aprofile+user%3Ainference'
  + '&code_challenge=Zx9_kQ-abc123DEF456ghi789JKL012mno345PQR678s&code_challenge_method=S256&state=f046-test-state-0123456789'
export const CLAUDE_INVALID_LINE = 'Invalid code. Please make sure the full code was copied.'

/** codex `login --device-auth` 的输出（探针 H2 形状），在网址中间、码之前切块。 */
export const CODEX_CHUNKS: readonly string[] = [
  `exec ${CODEX_COMMAND}\r\n`,
  'WARNING: proceeding, even though we could not create PATH aliases: Refusing to create helper binaries under temporary dir "/tmp" '
    + '(codex_home: AbsolutePathBuf("/tmp/f046-home-TEST/.codex"))\r\n\r\n'
    + `${E}[1mWelcome to Codex${E}[0m [v0.162.1]\r\n${E}[2mOpenAI's command-line coding agent${E}[0m\r\n\r\n`
    + 'Follow these steps to sign in with ChatGPT using device code authorization:\r\n\r\n'
    + `1. Open this link in your browser and sign in to your account\r\n   ${E}[94mhttps://auth.op`,
  `enai.com/codex/device${E}[0m\r\n\r\n2. Enter this one-time code ${E}[90m(expires in 15 minutes)${E}[0m\r\n   `,
  `${E}[94m${CODEX_CODE}${E}[0m\r\n\r\n${E}[90m${CODEX_LAST_LINE}${E}[0m\r\n\r\n`,
]

/** claude `auth login` 的输出（探针 H3 形状），在网址查询串中间切块。 */
export const CLAUDE_CHUNKS: readonly string[] = [
  `exec ${CLAUDE_COMMAND}\r\n`,
  'Opening browser to sign in…\r\n',
  `If the browser didn't open, visit: ${E}[36m${CLAUDE_URL.slice(0, 90)}`,
  `${CLAUDE_URL.slice(90)}${E}[39m\r\n`,
  'Paste code here if prompted > ',
]

/** Claude 收到错误授权码后的回应（探针 H3 `screenAfter`）。 */
export const CLAUDE_INVALID_CHUNK = `\r\n${E}[31m${CLAUDE_INVALID_LINE}${E}[39m\r\n`

export const joined = (chunks: readonly string[], n = chunks.length): string => chunks.slice(0, n).join('')

// ---------------------------------------------------------------- 登录终端替身

export interface LoginScript {
  /** 宿主确认关闭前，保持终端清理挂起。 */
  readonly closeAck?: Promise<void>
  /** mount 之后多少毫秒可写（默认 10）：先给一帧空快照，15 ms 后一帧 output 提示符。 */
  readonly readyAt?: number
  /** 降级：视图报 issue / 一直不可写。 */
  readonly fail?: 'terminalLimit' | 'missingTerminal' | 'neverWritable'
  /** 写入 `exec <命令>\r` 之后 CLI 依次吐出的输出块（`at` 相对写入时刻，毫秒）。 */
  readonly afterExec?: readonly { readonly at: number; readonly data: string }[]
  /** 收到第 nth 次（从 1 起）授权码时的回应：输出块，`exit` 为真时随后退出。 */
  readonly onCode?: (code: string, nth: number) => { readonly data?: string; readonly exit?: boolean } | undefined
}

export interface LoginTerminal {
  readonly args: readonly unknown[]
  mounts: number
  unmounts: number
  readonly acks: number[]
  /** 已吐出的帧的 revision（按顺序）。 */
  readonly revisions: number[]
  readonly writes: string[]
  readonly closeArgs: unknown[][]
  /** 卸载时仍挂着的订阅数（应为 0：先取消订阅再卸载）。 */
  listenersAtUnmount: number | undefined
  /** close 时是否已卸载。 */
  unmountedAtClose: boolean | undefined
  /** close 时仍挂着的订阅数。 */
  listenersAtClose: number | undefined
  exited: boolean
  /** 测试直接驱动 CLI：吐一块输出 / 让 CLI 退出（如用户在网页上授权完成、codex 自己退出）。 */
  emit(data: string): void
  exit(): void
  /** 终端以 `info.state = failed` 结束（上游 WebTerminalInfo 的第三种取值）。 */
  crash(): void
}

export interface LoginWorld extends World {
  readonly terminals: LoginTerminal[]
  /** `deps.recheck` 被调用的次数。 */
  readonly rechecks: () => number
  /** `hold` 模式下放行挂起的 recheck。 */
  releaseRecheck(value: { readonly signedIn: boolean } | undefined): void
}

export interface LoginWorldOptions extends WorldOptions {
  readonly login?: LoginScript
  /** recheck 的结果；`hold` = 挂起直到 `releaseRecheck`。 */
  readonly recheck?: { readonly signedIn: boolean } | undefined | 'hold'
}

/** 授权网址与码之类的 output 帧：CLI 脚本默认值。 */
export const CODEX_SCRIPT: LoginScript = { afterExec: CODEX_CHUNKS.map((data, i) => ({ at: 5 + i * 15, data })) }
export const CLAUDE_SCRIPT: LoginScript = { afterExec: CLAUDE_CHUNKS.map((data, i) => ({ at: 5 + i * 15, data })) }

export function createLoginWorld(o: LoginWorldOptions = {}): LoginWorld {
  const base = createWorld(o)
  const timers = new Set<ReturnType<typeof setTimeout>>()
  const later = (ms: number, fn: () => void): void => { const t = setTimeout(() => { timers.delete(t); fn() }, ms); timers.add(t) }
  const terminals: LoginTerminal[] = []
  const byKey = new Map<string, { terminal: LoginTerminal; view: unknown; listeners: ReadonlySet<() => void> }>()
  let rechecks = 0
  let pendingRecheck: ((v: { readonly signedIn: boolean } | undefined) => void) | undefined
  const log = base.log
  const script = o.login ?? CODEX_SCRIPT

  const makeView = (args: readonly unknown[]): { terminal: LoginTerminal; view: unknown; listeners: ReadonlySet<() => void> } => {
    type Frame = { type: 'snapshot'; screen: string } | { type: 'output'; data: string }
    type Item = { readonly kind: 'frame'; readonly frame: Frame } | { readonly kind: 'exit'; readonly as?: 'exited' | 'failed' }
    let state: Record<string, unknown> = { phase: 'creating', writable: false, info: { state: 'running', title: 'bash' } }
    const listeners = new Set<() => void>()
    const notify = (): void => { for (const l of listeners) l() }
    const queue: Item[] = []
    let revision = 0
    let awaitingAck = false
    let codes = 0
    const pump = (): void => {
      while (!awaitingAck && queue.length > 0) {
        const item = queue.shift() as Item
        if (item.kind === 'exit') {
          terminal.exited = true
          state = { ...state, writable: false, info: { state: item.as ?? 'exited', title: 'bash' } }
          log.push(`login.${item.as ?? 'exited'}`)
          notify()
          continue
        }
        revision += 1
        terminal.revisions.push(revision)
        log.push(`login.frame:${String(revision)}:${item.frame.type}`)
        state = { ...state, render: { revision, frame: { ...item.frame, sequence: revision } } }
        awaitingAck = true
        notify()
      }
    }
    const enqueue = (item: Item): void => { queue.push(item); later(1, pump) }
    const terminal: LoginTerminal = {
      args, mounts: 0, unmounts: 0, acks: [], revisions: [], writes: [], closeArgs: [],
      listenersAtUnmount: undefined, unmountedAtClose: undefined, listenersAtClose: undefined, exited: false,
      emit(data) { enqueue({ kind: 'frame', frame: { type: 'output', data } }) },
      exit() { enqueue({ kind: 'exit' }) },
      crash() { enqueue({ kind: 'exit', as: 'failed' }) },
    }
    const start = (): void => {
      const ready = script.readyAt ?? 10
      later(ready, () => {
        if (script.fail === 'terminalLimit' || script.fail === 'missingTerminal') {
          state = { ...state, phase: 'failed', writable: false, issue: script.fail, error: 'terminal/unavailable' }
          notify()
          return
        }
        if (script.fail === 'neverWritable') { state = { ...state, phase: 'connecting' }; notify(); return }
        state = { ...state, phase: 'connected', writable: true }
        notify()
        enqueue({ kind: 'frame', frame: { type: 'snapshot', screen: '' } })
        later(15, () => { terminal.emit('u@lab:~/.dsh/profiles/orkest/orkest/host-terminal$ ') })
      })
    }
    const view = {
      state: {
        getSnapshot: (): Record<string, unknown> => state,
        subscribe(listener: () => void): () => void {
          listeners.add(listener)
          let live = true
          return () => { if (live) { live = false; listeners.delete(listener); log.push('login.unsubscribe') } }
        },
      },
      mount(): () => void {
        terminal.mounts += 1
        log.push('login.mount')
        if (terminal.mounts === 1) start()
        let live = true
        return () => {
          if (!live) return
          live = false
          terminal.unmounts += 1
          terminal.listenersAtUnmount = listeners.size
          log.push('login.unmount')
        }
      },
      acknowledge(r: number): void {
        terminal.acks.push(r)
        if (r === revision) { awaitingAck = false; later(1, pump) }
      },
      write(data: string): void {
        terminal.writes.push(data)
        log.push(`login.write:${JSON.stringify(data)}`)
        if (terminal.exited) return
        if (data.startsWith('exec ')) {
          for (const step of script.afterExec ?? []) later(step.at, () => { terminal.emit(step.data) })
          return
        }
        if (data === '\x03') { later(5, () => { terminal.emit('^C\r\n'); terminal.exit() }); return }
        if (data.endsWith('\r')) {
          codes += 1
          const reply = script.onCode?.(data.slice(0, -1), codes)
          if (reply?.data !== undefined) later(10, () => { terminal.emit(reply.data as string) })
          if (reply?.exit === true) later(20, () => { terminal.exit() })
        }
      },
      resize(): void { log.push('login.resize') },
      close(): Promise<void> {
        log.push('login.view.close')
        return script.closeAck ?? Promise.resolve()
      },
    }
    return { terminal, view, listeners }
  }

  const webTerminals = {
    view(...args: unknown[]): unknown {
      base.viewCalls.push(args)
      log.push(`login.view:${args.map(String).join(',')}`)
      const key = `${String(args[0])}/${String(args[1])}`
      const cached = byKey.get(key)
      if (cached !== undefined) return cached.view
      const made = makeView(args)
      byKey.set(key, made)
      terminals.push(made.terminal)
      return made.view
    },
    close(...args: unknown[]): void {
      log.push(`login.close:${args.map(String).join(',')}`)
      const hit = byKey.get(`${String(args[0])}/${String(args[1])}`)
      if (hit === undefined) return
      hit.terminal.closeArgs.push(args)
      hit.terminal.unmountedAtClose = hit.terminal.unmounts > 0
      hit.terminal.listenersAtClose = hit.listeners.size
    },
    retainTabs(): void { log.push('login.retainTabs') },
  }
  if (base.deps.webTerminals !== undefined) {
    base.deps.webTerminals = new Proxy(webTerminals, {
      get(target, p, receiver) { if (typeof p === 'string' && p !== 'then') base.touched.add(`webTerminals.${p}`); return Reflect.get(target, p, receiver) as unknown },
    })
  }
  base.deps.recheck = (): Promise<{ readonly signedIn: boolean } | undefined> => {
    rechecks += 1
    log.push('recheck')
    if (o.recheck === 'hold') return new Promise(resolve => { pendingRecheck = resolve })
    return Promise.resolve('recheck' in o ? o.recheck as { readonly signedIn: boolean } | undefined : { signedIn: false })
  }
  base.deps.timing = { writableTimeoutMs: 250, quietMs: 40, outputCapMs: 200, urlTimeoutMs: 400, pollMs: 5 }
  const stopBase = base.stop.bind(base)
  return Object.assign(base, {
    terminals,
    rechecks: () => rechecks,
    releaseRecheck(value: { readonly signedIn: boolean } | undefined) { pendingRecheck?.(value); pendingRecheck = undefined },
    stop() { stopBase(); for (const t of timers) clearTimeout(t); timers.clear() },
  })
}
