/**
 * app-server 连接：行分隔 JSON-RPC 2.0 的收发、请求超时、服务端请求分派、进程退出观测。
 *
 * 进程来自 `runner.spawn`（→ `ctx.subprocess`），本文件**不 spawn**：自己起进程会让
 * `subprocess-ssh` 那条免费的远程路径静默作废（ADR-0009 修订记录 P-SUBPROC）。
 *
 * 超时全部显式（镜像 F001 spike 的实测默认值，见 `CODEX_TIMEOUTS`），任何 RPC 悬挂都会以
 * `protocol` 分类失败，而不是把调用方挂住。
 */

import { executorFailure } from '@qiaozhi/orkest-contracts'
import type { ManagedProcess } from '@qiaozhi/orkest-runner-local'

import { codexError } from './errors.ts'
import { JSONRPC_VERSION, type RpcNotificationFrame, type RpcRequestFrame, type RpcResponseFrame } from './frames.ts'

/** 超时默认值；每一项都注明用途（值与 F001 spike 实测一致）。 */
export const CODEX_TIMEOUTS = {
  /** `initialize` 的本地握手预算。 */
  handshakeMs: 30_000,
  /** `thread/start` / `thread/resume` 会刷新模型目录与 MCP，健康调用可超过 30s。 */
  threadSetupMs: 60_000,
  /** `turn/start` 归入握手桶。 */
  turnStartMs: 30_000,
  /** `turn/interrupt` 后等待权威应答。 */
  interruptMs: 2_000,
  /**
   * `turn/interrupt` 撞上「轮次尚未就绪」竞态时的重试预算（T103 实测：`turn/start` 已给出
   * turnId，但 app-server 在收到 `turn/started` 前回 -32600 `no active turn to interrupt`）。
   */
  interruptRaceBudgetMs: 3_000,
  /** 上述竞态的重试间隔。 */
  interruptRaceRetryMs: 200,
  /** 通用请求预算（账户 / 模型目录这类只读查询）。 */
  requestMs: 15_000,
} as const

/** 连接钩子：通知、服务端请求、无法解析的行、进程退出。 */
export interface CodexConnectionHooks {
  onNotification(method: string, params: unknown): void
  onServerRequest(id: number | string, method: string, params: unknown): void
  onUnparsed(line: string): void
  onExit(code: number | null, error?: unknown): void
}

interface Pending {
  readonly method: string
  readonly resolve: (value: unknown) => void
  readonly reject: (error: Error) => void
  readonly timer: ReturnType<typeof setTimeout>
}

/** 保留的 stderr 行数（诊断用，不参与判定）。 */
const STDERR_TAIL_LINES = 20

/** stdout 结束到进程退出之间等真实退出码的宽限（超时按 null 记，不伪装成正常退出）。 */
const EXIT_GRACE_MS = 250

/** 一个 app-server 进程上的 JSON-RPC 连接。 */
export class CodexConnection {
  readonly #process: ManagedProcess
  readonly #hooks: CodexConnectionHooks
  readonly #timeouts: typeof CODEX_TIMEOUTS
  readonly #pending = new Map<number, Pending>()
  readonly #stderr: string[] = []
  #nextId = 0
  #closed = false
  #exited = false

  /**
   * @param options - 进程（来自 runner）、钩子与超时覆盖。
   */
  constructor(options: {
    process: ManagedProcess
    hooks: CodexConnectionHooks
    timeouts?: Partial<typeof CODEX_TIMEOUTS>
  }) {
    this.#process = options.process
    this.#hooks = options.hooks
    this.#timeouts = { ...CODEX_TIMEOUTS, ...options.timeouts }
  }

  /** 连接是否已关闭（本端主动关闭或进程已退出）。 */
  get closed(): boolean {
    return this.#closed || this.#exited
  }

  /** 最近若干行 stderr（诊断用；失败时拼进原因）。 */
  get stderrTail(): string {
    return this.#stderr.join('\n')
  }

  /** 起读循环与退出观测（同步返回，本方法不抛）。 */
  start(): void {
    void this.#read()
    void this.#watchStderr()
    void this.#process.exit.then(
      outcome => { this.#handleExit(outcome.code) },
      (error: unknown) => { this.#handleExit(null, error) },
    )
  }

  /** 发一个请求并等应答；超时 / 进程退出以稳定分类拒绝。 */
  request<T = unknown>(method: string, params?: unknown, timeoutMs: number = this.#timeouts.requestMs): Promise<T> {
    if (this.closed) {
      return Promise.reject(codexError('process_exit', `codex app-server 不可用（已退出或连接已关闭）：${method}`))
    }
    this.#nextId += 1
    const id = this.#nextId
    const frame: RpcRequestFrame = {
      jsonrpc: JSONRPC_VERSION,
      id,
      method,
      ...(params === undefined ? {} : { params }),
    }
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id)
        reject(codexError('protocol', `codex ${method}: 超过 ${timeoutMs}ms 未响应（timeout）`))
      }, timeoutMs)
      this.#pending.set(id, {
        method,
        resolve: value => { resolve(value as T) },
        reject,
        timer,
      })
      this.#write(frame)
    })
  }

  /** 发通知（无应答，如 `initialized`）。 */
  notify(method: string, params?: unknown): void {
    const frame: RpcNotificationFrame = {
      jsonrpc: JSONRPC_VERSION,
      method,
      ...(params === undefined ? {} : { params }),
    }
    this.#write(frame)
  }

  /** 应答一个服务端请求。 */
  respond(id: number | string, result: unknown): void {
    const frame: RpcResponseFrame = { jsonrpc: JSONRPC_VERSION, id, result }
    this.#write(frame)
  }

  /** 以一个 JSON-RPC error 应答服务端请求（不支持的方法必须明确拒绝，不能悬挂）。 */
  respondError(id: number | string, code: number, message: string): void {
    const frame: RpcResponseFrame = { jsonrpc: JSONRPC_VERSION, id, error: { code, message } }
    this.#write(frame)
  }

  /** 关闭：拒绝在飞请求、关 stdin、回收进程（幂等）。 */
  async close(): Promise<void> {
    if (this.#closed) {
      await this.#process.waitForExit(AbortSignal.timeout(this.#timeouts.interruptMs + 2_000)).catch(() => false)
      return
    }
    this.#closed = true
    this.#rejectAll(codexError('process_exit', 'codex app-server 连接已关闭'))
    try {
      this.#process.endStdin()
    } catch {
      // stdin 可能已关闭：真相在退出码里，不让它顶掉释放路径。
    }
    await this.#process.terminate()
  }

  #write(frame: RpcRequestFrame | RpcNotificationFrame | RpcResponseFrame): void {
    if (this.closed) return
    try {
      this.#process.write(`${JSON.stringify(frame)}\n`)
    } catch (error) {
      // 子进程先死时写 stdin 会抛：如实变成一次请求失败，别掀掉调用方。
      this.#handleExit(null, error)
    }
  }

  async #read(): Promise<void> {
    try {
      for await (const line of this.#process.lines) this.#handleLine(line)
    } catch (error) {
      // 输出通道自己断了：归 process_exit（带原始文本），不降级成「协议错误」。
      this.#handleExit(null, codexError('process_exit', `codex app-server 的输出通道异常结束：${String(error)}`, error))
      return
    }
    if (this.#exited || this.#closed) return
    // stdout 结束：进程即将退出。优先取真实退出码（有界等待），拿不到就如实写 null——
    // 「exit 永不 settle」的 provider 也必须让会话收到 exited 并结束迭代（否则 dispose 会挂）。
    let timer: ReturnType<typeof setTimeout> | undefined
    const code = await Promise.race([
      this.#process.exit.then(outcome => outcome.code, () => null),
      new Promise<number | null>(resolve => { timer = setTimeout(() => resolve(null), EXIT_GRACE_MS) }),
    ])
    if (timer !== undefined) clearTimeout(timer)
    this.#handleExit(code)
  }

  async #watchStderr(): Promise<void> {
    try {
      for await (const line of this.#process.stderr) {
        this.#stderr.push(line)
        if (this.#stderr.length > STDERR_TAIL_LINES) this.#stderr.shift()
      }
    } catch {
      // stderr 通道断了不影响判定。
    }
  }

  #handleLine(line: string): void {
    const trimmed = line.trim()
    if (trimmed.length === 0) return
    let message: Record<string, unknown>
    try {
      message = JSON.parse(trimmed) as Record<string, unknown>
    } catch {
      this.#hooks.onUnparsed(trimmed)
      return
    }
    const method = message.method
    if (typeof method === 'string') {
      if (message.id !== undefined) {
        this.#hooks.onServerRequest(message.id as number | string, method, message.params)
      } else {
        this.#hooks.onNotification(method, message.params)
      }
      return
    }
    if (message.id !== undefined) {
      this.#settle(message)
      return
    }
    this.#hooks.onUnparsed(trimmed)
  }

  #settle(message: Record<string, unknown>): void {
    const id = Number(message.id)
    const pending = this.#pending.get(id)
    if (pending === undefined) return
    clearTimeout(pending.timer)
    this.#pending.delete(id)
    const error = message.error as { message?: unknown; code?: unknown } | undefined
    if (error !== undefined && error !== null) {
      pending.reject(
        codexError(
          'protocol',
          `codex ${pending.method}: ${String(error.message ?? 'error')}`,
          error,
        ),
      )
      return
    }
    pending.resolve(message.result)
  }

  #rejectAll(error: Error): void {
    const pending = [...this.#pending.values()]
    this.#pending.clear()
    for (const entry of pending) {
      clearTimeout(entry.timer)
      entry.reject(error)
    }
  }

  #handleExit(code: number | null, error?: unknown): void {
    if (this.#exited) return
    this.#exited = true
    const failure = executorFailure(
      error ?? {
        class: 'process_exit',
        message: `codex app-server 已退出（exit code ${String(code)}）${this.stderrTail.length > 0 ? `；stderr：${this.stderrTail}` : ''}`,
      },
    )
    this.#rejectAll(codexError(failure.class, failure.message, failure.detail))
    this.#hooks.onExit(code, error)
  }
}
