/**
 * 可控的假 ACP agent（进程替身）：报文形状取自 `spikes/executor-opencode/evidence/` 的真实报文（opencode 1.18.3x）。
 *
 * 客户端写进 stdin 的每条请求按方法交给脚本处理；`session/prompt` 缺省挂起，由测试决定何时回执。
 */

import type { ExecutorEvent } from '@qiaozhi/orkest-contracts'

import type { AcpProcessLike } from '../../src/types.ts'

export interface Written {
  readonly id?: number | string
  readonly method?: string
  readonly params?: Record<string, unknown>
  readonly result?: unknown
  readonly error?: { code: number; message: string }
}

/** 真实的 `initialize` 回执（opencode 1.18.32，resume 与 load 都声明）。 */
export const INIT_RESULT = {
  protocolVersion: 1,
  agentCapabilities: { loadSession: true, mcpCapabilities: { http: true, sse: true }, promptCapabilities: { embeddedContext: true, image: true }, sessionCapabilities: { close: {}, fork: {}, list: {}, resume: {} } },
  authMethods: [{ description: 'Run `opencode auth login` in the terminal', name: 'Login with opencode', id: 'opencode-login' }],
  agentInfo: { name: 'OpenCode', version: '1.18.32' },
}

/** 真实的 `configOptions`（T005，截取样本值）。 */
export function configOptions(mode = 'build', model = 'opencode-go/deepseek-v4.1-flash'): unknown[] {
  return [
    { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: model, options: [{ value: 'opencode-go/deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash' }, { value: 'opencode-go/glm-5.3', name: 'GLM-5.3' }] },
    { id: 'effort', name: 'Effort', category: 'thought_level', type: 'select', currentValue: 'low', options: ['low', 'high', 'max', 'none', 'minimal', 'medium', 'default'].map(value => ({ value, name: value })) },
    { id: 'mode', name: 'Session Mode', category: 'mode', type: 'select', currentValue: mode, options: [{ value: 'build', name: 'build' }, { value: 'plan', name: 'plan' }] },
  ]
}

/** 真实的权限选项（gate-p3）。 */
export const PERMISSION_OPTIONS = [
  { optionId: 'once', kind: 'allow_once', name: 'Allow once' },
  { optionId: 'always', kind: 'allow_always', name: 'Always allow' },
  { optionId: 'reject', kind: 'reject_once', name: 'Reject' },
]

export const SESSION_ID = 'ses_f46e72734ffeLP7BOJrf3k6hgE'

type Handler = (message: Written) => unknown | Promise<unknown> | typeof HANG

/** 处理器返回它表示「不应答」。 */
export const HANG = Symbol('hang')

export class FakeAcpProcess implements AcpProcessLike {
  readonly pid = undefined
  readonly written: Written[] = []
  readonly handlers = new Map<string, Handler>()
  readonly #lines: string[] = []
  readonly #waiters: ((r: IteratorResult<string>) => void)[] = []
  #exited = false
  #resolveExit!: (value: { code: number | null }) => void
  readonly exit: Promise<{ code: number | null }>
  terminated = 0
  stdinEnded = false
  #agentReqId = 0
  readonly #agentPending = new Map<number, (m: Written) => void>()

  constructor() {
    this.exit = new Promise(resolve => { this.#resolveExit = resolve })
    this.handlers.set('initialize', () => INIT_RESULT)
    this.handlers.set('session/new', () => ({ sessionId: SESSION_ID, configOptions: configOptions() }))
    this.handlers.set('session/resume', () => ({ configOptions: configOptions() }))
    this.handlers.set('session/load', () => ({ configOptions: configOptions() }))
    this.handlers.set('session/set_config_option', message => {
      const params = message.params as { configId: string; value: string }
      const opts = configOptions() as { id: string; currentValue: string }[]
      return { configOptions: opts.map(o => (o.id === params.configId ? { ...o, currentValue: params.value } : o)) }
    })
    this.handlers.set('session/prompt', () => HANG)
  }

  get exited(): boolean {
    return this.#exited
  }

  readonly lines: AsyncIterable<string> = {
    [Symbol.asyncIterator]: () => ({
      next: () => {
        const line = this.#lines.shift()
        if (line !== undefined) return Promise.resolve({ value: line, done: false })
        if (this.#exited) return Promise.resolve({ value: undefined as never, done: true })
        return new Promise(resolve => { this.#waiters.push(resolve) })
      },
    }),
  }

  readonly #errLines: string[] = []
  readonly #errWaiters: ((r: IteratorResult<string>) => void)[] = []

  readonly stderr: AsyncIterable<string> = {
    [Symbol.asyncIterator]: () => ({
      next: () => {
        const line = this.#errLines.shift()
        if (line !== undefined) return Promise.resolve({ value: line, done: false })
        if (this.#exited) return Promise.resolve({ value: undefined as never, done: true })
        return new Promise(resolve => { this.#errWaiters.push(resolve) })
      },
    }),
  }

  /** agent 写一行 stderr。 */
  err(line: string): void {
    const waiter = this.#errWaiters.shift()
    if (waiter !== undefined) waiter({ value: line, done: false })
    else this.#errLines.push(line)
  }

  write(data: string): void {
    if (this.#exited) throw new Error('write after exit')
    for (const line of data.split('\n').filter(l => l.trim().length > 0)) {
      const message = JSON.parse(line) as Written
      this.written.push(message)
      if (message.method === undefined && message.id !== undefined) {
        this.#agentPending.get(Number(message.id))?.(message)
        this.#agentPending.delete(Number(message.id))
        continue
      }
      if (message.method === undefined || message.id === undefined) continue
      const handler = this.handlers.get(message.method)
      void Promise.resolve(handler === undefined ? { __error: { code: -32601, message: `unknown ${message.method}` } } : handler(message)).then(result => {
        if (result === HANG || this.#exited) return
        const error = (result as { __error?: unknown } | undefined)?.__error
        this.send(error === undefined ? { jsonrpc: '2.0', id: message.id, result } : { jsonrpc: '2.0', id: message.id, error })
      })
    }
  }

  endStdin(): void {
    this.stdinEnded = true
  }

  async terminate(): Promise<void> {
    this.terminated += 1
    this.die(null)
  }

  /** 进程退出（外部杀死 / 崩溃）。 */
  die(code: number | null = 1): void {
    if (this.#exited) return
    this.#exited = true
    for (const waiter of [...this.#waiters.splice(0), ...this.#errWaiters.splice(0)]) waiter({ value: undefined as never, done: true })
    this.#resolveExit({ code })
  }

  /** agent → client 的一行。 */
  send(message: Record<string, unknown>): void {
    if (this.#exited) return
    const line = JSON.stringify(message)
    const waiter = this.#waiters.shift()
    if (waiter !== undefined) waiter({ value: line, done: false })
    else this.#lines.push(line)
  }

  update(update: Record<string, unknown>, sessionId = SESSION_ID): void {
    this.send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update } })
  }

  /** agent 发一个反向请求，返回客户端的应答。 */
  request(method: string, params: Record<string, unknown>): Promise<Written> {
    const id = this.#agentReqId
    this.#agentReqId += 1
    return new Promise(resolve => {
      this.#agentPending.set(id, resolve)
      this.send({ jsonrpc: '2.0', id, method, params })
    })
  }

  /** 应答最近一个指定方法的请求（用于挂起的 prompt）。 */
  respond(method: string, result: unknown, index = -1): void {
    const matches = this.written.filter(w => w.method === method && w.id !== undefined)
    const target = matches.at(index)
    if (target === undefined) throw new Error(`没有 ${method} 请求可应答`)
    this.send({ jsonrpc: '2.0', id: target.id, result })
  }

  requests(method: string): Written[] {
    return this.written.filter(w => w.method === method)
  }
}

/** 收集会话事件直到谓词成立（或超时）。 */
export async function collectUntil(events: AsyncIterable<ExecutorEvent>, sink: ExecutorEvent[], until: (e: ExecutorEvent, all: readonly ExecutorEvent[]) => boolean, timeoutMs = 3000): Promise<void> {
  const iterator = events[Symbol.asyncIterator]()
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const remaining = deadline - Date.now()
    if (remaining <= 0) throw new Error(`等待事件超时；已收到：${sink.map(e => e.kind + (e.kind === 'status' ? `:${e.state}` : '')).join(', ')}`)
    const next = await Promise.race([iterator.next(), new Promise<'timeout'>(resolve => { setTimeout(() => { resolve('timeout') }, remaining) })])
    if (next === 'timeout') continue
    if (next.done === true) return
    sink.push(next.value)
    if (until(next.value, sink)) return
  }
}

export const tick = (ms = 5): Promise<void> => new Promise(resolve => { setTimeout(resolve, ms) })

/** 等某个条件成立（轮询）。 */
export async function waitFor(check: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!check()) {
    if (Date.now() > deadline) throw new Error('waitFor 超时')
    await tick(5)
  }
}

/** 后台持续把事件收进数组（测试用 `waitFor` 断言）。 */
export function drain(events: AsyncIterable<ExecutorEvent>): ExecutorEvent[] {
  const sink: ExecutorEvent[] = []
  void (async () => { for await (const event of events) sink.push(event) })()
  return sink
}
