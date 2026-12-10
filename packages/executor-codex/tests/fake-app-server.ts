/**
 * 离线测试夹具（一）：**假 codex app-server**。
 *
 * 不 spawn 真进程、不消耗账号额度。`FakeAppServer` 扮演
 * `codex app-server --listen stdio://`——按真实协议（codex-cli 0.154.0 的
 * `generate-json-schema` 输出与 F001 实测 fixture）解析客户端帧、回真实形状的应答，
 * 并能把服务端通知 / 服务端请求（审批）推给被测适配器。
 *
 * 它还负责**守住握手契约**：非 `initialize` 的请求若在 `initialized` 通知之前到达，
 * 一律回 `-32002 not initialized`；`turn/steer` 缺 `expectedTurnId`（或与活动轮次不符）回
 * 参数错误——缺了就红，而不是静默通过。违规同时记进 `violations`，供用例断言。
 */
import type { ManagedProcess, SpawnSpec } from '@qiaozhi/orkest-runner-local'

/** 一帧 JSON-RPC 报文（客户端写来的）。 */
export interface ClientFrame {
  jsonrpc?: string
  id?: number | string
  method?: string
  params?: Record<string, unknown>
  result?: unknown
  error?: { code?: number; message?: string }
}

/** 按键取值（夹具里到处要读未知形状）。 */
export function asRecord(value: unknown): Record<string, unknown> {
  return (value ?? {}) as Record<string, unknown>
}

class LineFeed implements AsyncIterable<string> {
  #queue: string[] = []
  #waiters: ((result: IteratorResult<string>) => void)[] = []
  #closed = false

  push(line: string): void {
    if (this.#closed) return
    const waiter = this.#waiters.shift()
    if (waiter) waiter({ value: line, done: false })
    else this.#queue.push(line)
  }

  close(): void {
    if (this.#closed) return
    this.#closed = true
    for (const waiter of this.#waiters.splice(0)) waiter({ value: undefined as never, done: true })
  }

  [Symbol.asyncIterator](): AsyncIterator<string> {
    return { next: () => this.#next() }
  }

  #next(): Promise<IteratorResult<string>> {
    if (this.#queue.length > 0) return Promise.resolve({ value: this.#queue.shift() as string, done: false })
    if (this.#closed) return Promise.resolve({ value: undefined as never, done: true })
    return new Promise(resolve => { this.#waiters.push(resolve) })
  }
}

interface PendingExit {
  (outcome: { code: number | null }): void
}

/** 一个假 codex app-server：既是 `ManagedProcess`，也是脚本化的服务端。 */
export class FakeAppServer {
  readonly spec: SpawnSpec
  /** 客户端 → 服务端的请求与通知（按到达顺序）。 */
  readonly frames: ClientFrame[] = []
  /** 客户端 → 服务端的应答（审批应答落这里）。 */
  readonly responses: ClientFrame[] = []
  /** 客户端原始写入（逐行）。 */
  readonly raw: string[] = []
  /** 握手违规（未 initialize / 未 initialized 就发别的请求）。 */
  readonly violations: string[] = []
  /** `turn/steer` 收到的参数（缺 `expectedTurnId` 时会在 `violations` 里留痕）。 */
  readonly steers: Record<string, unknown>[] = []
  readonly interrupts: Record<string, unknown>[] = []
  readonly turnInputs: unknown[] = []
  readonly handlers = new Map<string, (params: Record<string, unknown>, frame: ClientFrame) => unknown>()
  /** 当前活动轮次（`turn/start` 的应答里回报）。 */
  activeTurnId: string | undefined
  threadSeq = 0
  turnSeq = 0
  stdinEnded = false
  terminated = false
  exited = false
  readonly process: ManagedProcess

  readonly #stdout = new LineFeed()
  readonly #stderr = new LineFeed()
  #resolveExit: PendingExit = () => undefined
  #exit: Promise<{ code: number | null }> = Promise.resolve({ code: null })
  #initialized = false
  #sawInitialize = false

  /**
   * @param spec - 适配器交给 runner 的 spawn 规格（夹具据此断言 argv / cwd / env）。
   */
  constructor(spec: SpawnSpec) {
    this.spec = spec
    this.#exit = new Promise(resolve => { this.#resolveExit = resolve })
    const isExited = (): boolean => this.exited
    this.process = {
      pid: undefined,
      write: (data: string) => { this.#onWrite(data) },
      endStdin: () => { this.stdinEnded = true },
      lines: this.#stdout,
      stderr: this.#stderr,
      terminate: async () => { this.terminated = true; this.#finish(null) },
      waitForExit: async () => { await this.#exit; return true },
      exit: this.#exit,
      get exited() { return isExited() },
    }
  }

  /** 服务端 → 客户端通知（原生帧形状）。 */
  notify(method: string, params: Record<string, unknown>): void {
    this.#send({ jsonrpc: '2.0', method, params })
  }

  /** 服务端 → 客户端请求（审批 / 提问；需要客户端应答）。 */
  serverRequest(id: number, method: string, params: Record<string, unknown>): void {
    this.#send({ jsonrpc: '2.0', id, method, params })
  }

  /** 外部杀死进程（exit code 非 0）。 */
  crash(code: number): void {
    this.#finish(code)
  }

  /** 最近一次写来的某方法帧。 */
  lastFrame(method: string): ClientFrame | undefined {
    return [...this.frames].reverse().find(frame => frame.method === method)
  }

  methods(): string[] {
    return this.frames.map(frame => String(frame.method))
  }

  #finish(code: number | null): void {
    if (this.exited) return
    this.exited = true
    this.#stdout.close()
    this.#stderr.close()
    this.#resolveExit({ code })
  }

  #send(frame: Record<string, unknown>): void {
    this.#stdout.push(`${JSON.stringify(frame)}\n`)
  }

  #onWrite(data: string): void {
    for (const line of data.split('\n')) {
      const trimmed = line.trim()
      if (trimmed.length === 0) continue
      this.raw.push(trimmed)
      let frame: ClientFrame
      try {
        frame = JSON.parse(trimmed) as ClientFrame
      } catch {
        this.violations.push(`非 JSON 帧：${trimmed.slice(0, 120)}`)
        continue
      }
      this.#dispatch(frame)
    }
  }

  #dispatch(frame: ClientFrame): void {
    if (frame.method !== undefined && frame.id !== undefined) {
      this.frames.push(frame)
      this.#handleRequest(frame)
      return
    }
    if (frame.method !== undefined) {
      this.frames.push(frame)
      if (frame.method === 'initialized') {
        if (!this.#sawInitialize) this.violations.push('initialized 通知早于 initialize 请求')
        this.#initialized = true
      }
      return
    }
    if (frame.id !== undefined) {
      this.responses.push(frame)
      return
    }
    this.violations.push(`无法归类的帧：${JSON.stringify(frame).slice(0, 120)}`)
  }

  #handleRequest(frame: ClientFrame): void {
    const method = String(frame.method)
    if (method === 'initialize') {
      if (this.#sawInitialize) this.violations.push('重复 initialize')
      this.#sawInitialize = true
    } else if (!this.#initialized) {
      this.violations.push(`${method} 在 initialized 之前到达`)
      this.#send({ jsonrpc: '2.0', id: frame.id, error: { code: -32002, message: 'not initialized' } })
      return
    }

    const handler = this.handlers.get(method)
    if (handler) {
      try {
        const output = handler(asRecord(frame.params), frame)
        this.#send({ jsonrpc: '2.0', id: frame.id, result: output })
      } catch (error) {
        this.#send({
          jsonrpc: '2.0',
          id: frame.id,
          error: { code: -32602, message: error instanceof Error ? error.message : String(error) },
        })
      }
      return
    }
    const builtin = BUILTIN[method]
    if (builtin !== undefined) {
      try {
        this.#send({ jsonrpc: '2.0', id: frame.id, result: builtin(this, asRecord(frame.params)) })
      } catch (error) {
        this.#send({
          jsonrpc: '2.0',
          id: frame.id,
          error: { code: -32602, message: error instanceof Error ? error.message : String(error) },
        })
      }
      return
    }
    this.#send({ jsonrpc: '2.0', id: frame.id, error: { code: -32601, message: `method not found: ${method}` } })
  }
}

/** 内置应答：形状取自 codex-cli 0.154.0 的 `generate-json-schema` 与 F001 实测 fixture。 */
export const BUILTIN: Record<string, (server: FakeAppServer, params: Record<string, unknown>) => unknown> = {
  initialize: (_server, params) => ({
    userAgent: `codex-cli/0.154.0 (${String(asRecord(params.clientInfo).name ?? 'unknown')})`,
  }),
  'thread/start': (server, params) => {
    server.threadSeq += 1
    return {
      thread: { id: `th-${server.threadSeq}`, cwd: params.cwd ?? null, status: { type: 'idle' } },
      approvalPolicy: params.approvalPolicy ?? 'on-request',
      sandbox: params.sandbox ?? {},
      model: params.model ?? 'gpt-5.6-sol',
      modelProvider: 'openai',
      cwd: params.cwd ?? '/tmp',
    }
  },
  'thread/resume': (server, params) => {
    server.threadSeq += 1
    return {
      thread: { id: params.threadId ?? `th-${server.threadSeq}`, status: { type: 'idle' } },
      approvalPolicy: params.approvalPolicy ?? 'on-request',
      sandbox: params.sandbox ?? {},
      model: 'gpt-5.6-sol',
      modelProvider: 'openai',
      cwd: params.cwd ?? '/tmp',
    }
  },
  'turn/start': (server, params) => {
    server.turnSeq += 1
    const id = `turn-${server.turnSeq}`
    server.activeTurnId = id
    server.turnInputs.push(params.input)
    return { turn: { id, status: 'inProgress', items: [] } }
  },
  'turn/steer': (server, params) => {
    server.steers.push(params)
    const expected = params.expectedTurnId
    if (typeof expected !== 'string' || expected.length === 0) {
      server.violations.push('turn/steer 缺 expectedTurnId')
      throw new Error('turn/steer 缺 expectedTurnId')
    }
    if (expected !== server.activeTurnId) {
      server.violations.push(`turn/steer 的 expectedTurnId=${expected} 不是活动轮次 ${String(server.activeTurnId)}`)
      throw new Error('turn/steer expectedTurnId 不是活动轮次')
    }
    return { turnId: expected }
  },
  'turn/interrupt': (server, params) => {
    server.interrupts.push(params)
    return {}
  },
  'account/read': () => ({
    account: { type: 'chatgpt', email: 'dev@example.com', planType: 'plus' },
    requiresOpenaiAuth: true,
  }),
  'account/rateLimits/read': () => ({
    ordinaryUsageAllowed: true,
    rateLimits: {
      limitId: 'codex',
      limitName: null,
      primary: { usedPercent: 1, windowDurationMins: 300, resetsAt: 1789832326 },
      secondary: { usedPercent: 0, windowDurationMins: 10080, resetsAt: 1790419126 },
      credits: { hasCredits: false, unlimited: false, balance: '0' },
      planType: 'plus',
    },
  }),
  'model/list': () => ({
    data: [{ id: 'gpt-5.6-sol', displayName: 'gpt-5.6-sol' }, { id: 'gpt-5.6-terra' }],
    nextCursor: null,
  }),
}
