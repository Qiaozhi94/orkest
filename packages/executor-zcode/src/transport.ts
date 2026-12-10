/**
 * zcode app-server 的 NDJSON 传输（F008 design §2 `transport.ts`）。
 *
 * 报文没有 `jsonrpc` 字段：请求 `{ id, method, params }`，应答 `{ id, result }` / `{ id, error }`，通知 `{ method, params }`。
 * 服务端会**反向请求**客户端；每个反向请求都必须应答（未识别的回 `-32601` 并进诊断，不静默）。
 * 运行时对未应答的反向请求以**新的 wire id** 重发同一 `params.requestId`（门前探针 Q1：1s / 2s / 4s…封顶 10s）：
 * 这里按 `method + requestId` 去重——同一请求只交给处理器一次，应答回给**最近一条**报文的 wire id；
 * 应答之后再到的重发原样补回同一应答。
 *
 * 拉起只有两个入口（结构测试锁定，静默失效第 16 条）：
 * - {@link spawnMember}：成员进程，只经 `withZcodeIsolation` 合并隔离项与私有库路径，返回完整协议客户端；
 * - {@link spawnReadOnlyProbe}：只读探测进程（登录态与 zcode 本机用量），不设私有库，返回 {@link ZcodeReadOnlyClient}——
 *   只有 `readState()` / `usageStats()`，没有通用 `request`，类型上发不出 `session/*`。
 * 进程只来自调用方给的 spawn（runner，底层 `ctx.subprocess`）；本文件没有 `child_process`。
 */

import { APP_SERVER_ARGS } from './carrier.ts'
import { withZcodeIsolation } from './isolation.ts'
import { STDERR_SETTLE_MS, StderrTail, settledWithin } from './stderr.ts'

/** 进程句柄（runner 的 `ManagedProcess` 按结构声明）。 */
export interface ZcodeProcessLike {
  write(data: string): void
  endStdin(): void
  readonly lines: AsyncIterable<string>
  readonly stderr?: AsyncIterable<string>
  terminate(): Promise<void>
  readonly exit: Promise<{ code: number | null }>
  readonly exited: boolean
}

/** spawn 入口（runner 的 `spawn` 的子集；由插件传入）。 */
export type ZcodeSpawn = (spec: { readonly argv: readonly string[]; readonly cwd: string; readonly env?: Readonly<Record<string, string>> }) => ZcodeProcessLike

/** 一条报文（只声明用到的字段）。 */
export interface ZcodeMessage {
  readonly id?: number | string
  readonly method?: string
  readonly params?: Record<string, unknown>
  readonly result?: unknown
  readonly error?: { readonly code: number; readonly message: string; readonly data?: unknown }
}

/** 反向请求的应答。 */
export type ReverseReply = { readonly result: unknown } | { readonly error: { readonly code: number; readonly message: string } }

/** 反向请求处理器：同步或异步给出应答；同一 `requestId` 只被调用一次。 */
export type ReverseHandler = (params: Record<string, unknown>, method: string) => ReverseReply | Promise<ReverseReply>

/** 协议错误应答（保留 `code` 与 `data`，调用方据此分类：`-32022`、`-32031`…）。 */
export class ZcodeRpcError extends Error {
  readonly code: number
  readonly data: unknown
  readonly method: string
  constructor(method: string, error: { readonly code: number; readonly message: string; readonly data?: unknown }) {
    super(`${method} 失败（${String(error.code)}）：${error.message}`)
    this.code = error.code
    this.data = error.data
    this.method = method
  }
}

/** 传输层的观测出口。 */
export interface TransportObserver {
  /** 通知（`session/event`、`state.updated`、遥测…）。 */
  notification?(method: string, params: Record<string, unknown>): void
  /** 诊断：非协议行、未识别的反向请求、重发、处理器异常。 */
  diagnostic?(kind: string, detail: Record<string, unknown>): void
}

export const METHOD_NOT_FOUND = -32601

interface ReverseEntry {
  latestWireId: number | string
  reply?: ReverseReply
}

/** 一条连接：请求 / 应答配对、通知分发、反向请求分派与去重。 */
export class ZcodeConnection {
  readonly #proc: ZcodeProcessLike
  readonly #observer: TransportObserver
  readonly #pending = new Map<number, { resolve: (m: ZcodeMessage) => void; reject: (e: Error) => void }>()
  readonly #handlers = new Map<string, ReverseHandler>()
  readonly #reverse = new Map<string, ReverseEntry>()
  #nextId = 1
  #closed = false
  /** stderr 的有界尾部（持续消费；进程退出时附进失败原因，BUG-20261010003）。 */
  readonly stderr = new StderrTail()
  readonly #stderrDone: Promise<void>

  constructor(proc: ZcodeProcessLike, observer: TransportObserver = {}) {
    this.#proc = proc
    this.#observer = observer
    this.#stderrDone = proc.stderr === undefined ? Promise.resolve() : this.stderr.consume(proc.stderr)
    void this.#pump()
  }

  /** 等 stderr 读完（进程退出后管道可能还没读尽），最多 `ms`；永不拒绝。 */
  async stderrSettled(ms = STDERR_SETTLE_MS): Promise<void> {
    await settledWithin(this.#stderrDone, ms)
  }

  get closed(): boolean {
    return this.#closed
  }

  /** 登记反向请求处理器（按方法名；未登记的方法回 `-32601`）。 */
  handle(method: string, handler: ReverseHandler): void {
    this.#handlers.set(method, handler)
  }

  /**
   * 发请求并等应答。
   * @throws ZcodeRpcError 错误应答；Error 超时 / 进程退出。
   */
  request(method: string, params: Record<string, unknown>, timeoutMs: number): Promise<unknown> {
    if (this.#closed) return Promise.reject(new Error(`zcode 进程已退出，无法发送 ${method}`))
    const id = this.#nextId++
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id)
        reject(new Error(`zcode ${method}：超过 ${String(timeoutMs)}ms 未应答`))
      }, timeoutMs)
      timer.unref?.()
      this.#pending.set(id, {
        resolve: message => {
          clearTimeout(timer)
          if (message.error !== undefined) reject(new ZcodeRpcError(method, message.error))
          else resolve(message.result)
        },
        reject: error => { clearTimeout(timer); reject(error) },
      })
      this.#write({ id, method, params })
    })
  }

  #write(message: ZcodeMessage): void {
    if (this.#closed || this.#proc.exited) return
    try {
      this.#proc.write(`${JSON.stringify(message)}\n`)
    } catch {
      /* 进程刚退出：等待中的请求由 #close 统一结算 */
    }
  }

  async #pump(): Promise<void> {
    try {
      for await (const line of this.#proc.lines) this.#onLine(line)
    } catch {
      /* 输出流异常结束：按关闭处理 */
    }
    this.#close()
  }

  #close(): void {
    if (this.#closed) return
    this.#closed = true
    for (const pending of this.#pending.values()) pending.reject(new Error('zcode 进程在应答前退出'))
    this.#pending.clear()
  }

  #onLine(line: string): void {
    const text = line.trim()
    if (text.length === 0) return
    let message: ZcodeMessage
    try {
      message = JSON.parse(text) as ZcodeMessage
    } catch {
      this.#observer.diagnostic?.('non-protocol-line', { line: text.slice(0, 500) })
      return
    }
    if (message.method === undefined) {
      if (message.id === undefined) return
      const pending = this.#pending.get(Number(message.id))
      if (pending === undefined) return
      this.#pending.delete(Number(message.id))
      pending.resolve(message)
      return
    }
    const params = (typeof message.params === 'object' && message.params !== null ? message.params : {}) as Record<string, unknown>
    if (message.id === undefined) {
      this.#observer.notification?.(message.method, params)
      return
    }
    this.#onReverse(message.method, message.id, params)
  }

  #onReverse(method: string, wireId: number | string, params: Record<string, unknown>): void {
    const handler = this.#handlers.get(method)
    if (handler === undefined) {
      this.#observer.diagnostic?.('unhandled-reverse-request', { method })
      this.#write({ id: wireId, error: { code: METHOD_NOT_FOUND, message: `unhandled: ${method}` } })
      return
    }
    const requestId = typeof params['requestId'] === 'string' ? params['requestId'] : undefined
    if (requestId === undefined) {
      void this.#dispatch(method, params, handler, { latestWireId: wireId })
      return
    }
    const key = `${method}\u0000${requestId}`
    const entry = this.#reverse.get(key)
    if (entry !== undefined) {
      entry.latestWireId = wireId
      this.#observer.diagnostic?.('reverse-request-resent', { method, requestId })
      if (entry.reply !== undefined) this.#write({ id: wireId, ...entry.reply })
      return
    }
    const fresh: ReverseEntry = { latestWireId: wireId }
    this.#reverse.set(key, fresh)
    void this.#dispatch(method, params, handler, fresh)
  }

  async #dispatch(method: string, params: Record<string, unknown>, handler: ReverseHandler, entry: ReverseEntry): Promise<void> {
    let reply: ReverseReply
    try {
      reply = await handler(params, method)
    } catch (error) {
      this.#observer.diagnostic?.('reverse-handler-failed', { method, error: error instanceof Error ? error.message : String(error) })
      reply = { error: { code: -32603, message: `Orkest 处理 ${method} 失败` } }
    }
    entry.reply = reply
    this.#write({ id: entry.latestWireId, ...reply })
  }
}

/** 完整协议客户端（仅成员进程）。 */
export interface ZcodeMemberClient {
  readonly process: ZcodeProcessLike
  readonly connection: ZcodeConnection
  /** 本进程的私有库路径。 */
  readonly privateDbPath: string
}

/** 拉起一个成员 app-server 的入参。 */
export interface MemberSpawnInput {
  readonly spawn: ZcodeSpawn
  readonly shim: string
  readonly cwd: string
  readonly privateDbPath: string
  readonly callerEnv?: Readonly<Record<string, string>>
  readonly observer?: TransportObserver
}

/** 成员进程的唯一拉起入口：隔离项与私有库经 `withZcodeIsolation` 最后合并。 */
export function spawnMember(input: MemberSpawnInput): ZcodeMemberClient {
  const env = withZcodeIsolation(input.privateDbPath, input.callerEnv)
  const process = input.spawn({ argv: [input.shim, ...APP_SERVER_ARGS], cwd: input.cwd, env })
  return { process, connection: new ZcodeConnection(process, input.observer), privateDbPath: input.privateDbPath }
}

/** `workspace/readState` 的回执（只声明用到的字段）。 */
export interface ZcodeReadState {
  readonly settings?: {
    readonly model?: { readonly current?: { readonly modelId?: string; readonly providerId?: string }; readonly available?: readonly unknown[] }
    readonly permission?: unknown
  }
  readonly modelCatalog?: { readonly available?: readonly unknown[] }
  readonly [key: string]: unknown
}

/** 只读探测客户端：只有两个方法，没有通用 `request`（类型上发不出 `session/*`）。 */
export interface ZcodeReadOnlyClient {
  readState(workspace: string): Promise<ZcodeReadState>
  usageStats(range: string): Promise<unknown>
  close(): Promise<void>
}

/** 探测请求的时限。 */
export const PROBE_REQUEST_MS = 60_000

/** 只读探测进程的唯一拉起入口：不设私有库（读用户默认库）、不建会话、不发消息。 */
export function spawnReadOnlyProbe(input: { readonly spawn: ZcodeSpawn; readonly shim: string; readonly cwd: string; readonly observer?: TransportObserver }): ZcodeReadOnlyClient {
  const proc = input.spawn({ argv: [input.shim, ...APP_SERVER_ARGS], cwd: input.cwd })
  const connection = new ZcodeConnection(proc, input.observer)
  return {
    readState: async workspace => (await connection.request('workspace/readState', { workspace: { workspaceKey: workspace, workspacePath: workspace } }, PROBE_REQUEST_MS)) as ZcodeReadState,
    usageStats: range => connection.request('usage/stats', { range }, PROBE_REQUEST_MS),
    close: async () => {
      try { proc.endStdin() } catch { /* 已关闭 */ }
      await proc.terminate().catch(() => undefined)
    },
  }
}
