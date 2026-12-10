/**
 * 可控的假 zcode app-server（进程替身）：报文形状取自 `spikes/executor-zcode/evidence/` 的真实报文（zcode-app-cli 3.11.2-22 / 运行时 0.16.5）。
 *
 * 客户端写进 stdin 的每条请求按方法交给处理器；`session/create` 期间先发一次偏好反向请求（与真实运行时同序）。
 * 测试可推通知（`session/event`）、反向请求，并读取客户端的应答。
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs'

import type { ZcodeProcessLike } from '../../src/transport.ts'

export interface Written {
  readonly id?: number | string
  readonly method?: string
  readonly params?: Record<string, unknown>
  readonly result?: unknown
  readonly error?: { code: number; message: string; data?: unknown }
}

export const SESSION_ID = 'sess_4a1c0e5f-25c5-4b28-96c0-e44bc4493fb3'
export const MODEL = { modelId: 'glm-5.2', providerId: 'bigmodel' }

/** 真实的 `session/create` 回执（截取用到的字段）。 */
export function createResult(mode = 'build'): Record<string, unknown> {
  return { session: { sessionId: SESSION_ID, mode, model: MODEL, status: 'idle' }, projection: { mode, status: 'idle' }, protocol: { name: 'ZCode Protocol', version: 1 } }
}

/** 真实的权限请求（`zcode-c-approval.log`）。 */
export function permissionParams(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    input: { file_path: '/tmp/ws/probe-write.txt', content: 'HELLO_ORKEST' },
    reason: 'Tool has side effects and requires approval',
    requestId: 'perm_4cc17d9e-fb29-4548-b2a9-99c3c9554930',
    riskLevel: 'medium',
    sessionId: SESSION_ID,
    options: [
      { kind: 'allow_once', name: 'Allow once', optionId: 'allow_once', response: { decision: 'allow', reason: 'Approved once' } },
      { description: 'Do not ask again for matching requests in this project', kind: 'allow_always', name: 'Always allow in this project', optionId: 'allow_project', response: { decision: 'allow', permissionUpdates: [{ behavior: 'allow', rules: [{ toolName: 'Write', ruleContent: '/tmp/ws/probe-write.txt' }], type: 'addRules' }], reason: 'Approved for this project' } },
      { kind: 'deny', name: 'Deny', optionId: 'deny', response: { decision: 'deny', reason: 'Denied' } },
    ],
    toolCallId: 'call_d924436c24ef4bc0b80383dc',
    toolName: 'Write',
    turnId: 'turn_997d2643-2aa3-4e5a-bfa6-5c845c807e34',
    ...overrides,
  }
}

type Handler = (message: Written, fake: FakeZcodeProcess) => unknown | Promise<unknown> | typeof HANG | { readonly error: { code: number; message: string; data?: unknown } }

/** 处理器返回它表示「不应答」。 */
export const HANG = Symbol('hang')

export class FakeZcodeProcess implements ZcodeProcessLike {
  readonly written: Written[] = []
  readonly handlers = new Map<string, Handler>()
  readonly #lines: string[] = []
  readonly #waiters: ((r: IteratorResult<string>) => void)[] = []
  readonly #replies = new Map<string, (m: Written) => void>()
  #exited = false
  #resolveExit!: (value: { code: number | null }) => void
  readonly exit: Promise<{ code: number | null }>
  terminated = 0
  stdinEnded = false
  #reverseSeq = 0
  /** 拉起时的私有库路径（env 里的 `ZCODE_SESSION_DB_PATH`）；设了即模拟运行时「一拉起文件即创建」。 */
  privateDb: string | undefined
  /** 是否模拟创建私有库文件（Q14B 反例用 false）。 */
  createsPrivateDb = true

  constructor() {
    this.exit = new Promise(resolve => { this.#resolveExit = resolve })
    this.handlers.set('session/create', async (_m, fake) => {
      await fake.reverse('session/requestRuntimePreferences', { sessionId: SESSION_ID, scope: 'runtime-materialization' })
      return createResult()
    })
    this.handlers.set('session/subscribe', () => ({ eventSeq: 0, events: [], sessionId: SESSION_ID }))
    this.handlers.set('session/send', () => ({ accepted: true, sessionId: SESSION_ID, stateRevision: 1 }))
    this.handlers.set('session/setThoughtLevel', () => ({}))
    this.handlers.set('session/setMode', () => ({}))
    this.handlers.set('session/resume', () => createResult())
    this.handlers.set('session/read', () => ({ projection: { mode: 'build' }, messages: [] }))
  }

  get exited(): boolean {
    return this.#exited
  }

  /** 模拟运行时在拉起时按 env 创建私有库。 */
  started(env: Readonly<Record<string, string>> | undefined): void {
    const path = env?.['ZCODE_SESSION_DB_PATH']
    this.privateDb = path
    if (path !== undefined && this.createsPrivateDb && !existsSync(path)) writeFileSync(path, '')
  }

  write(data: string): void {
    for (const line of data.split('\n')) {
      if (line.trim().length === 0) continue
      const message = JSON.parse(line) as Written
      this.written.push(message)
      if (message.method === undefined) {
        this.#replies.get(String(message.id))?.(message)
        continue
      }
      void this.#answer(message)
    }
  }

  async #answer(message: Written): Promise<void> {
    const handler = this.handlers.get(message.method ?? '')
    if (handler === undefined) { this.push({ id: message.id, error: { code: -32601, message: `unknown method ${String(message.method)}` } }); return }
    const result = await handler(message, this)
    if (result === HANG) return
    if (typeof result === 'object' && result !== null && 'error' in result) { this.push({ id: message.id, error: (result as { error: Written['error'] }).error }); return }
    this.push({ id: message.id, result })
  }

  /** 发一条反向请求，等客户端应答（`wireId` 缺省自增，重发时传同一 params 不同 wireId）。 */
  reverse(method: string, params: Record<string, unknown>, wireId?: string): Promise<Written> {
    const id = wireId ?? `server-${String(++this.#reverseSeq)}`
    const replied = new Promise<Written>(resolve => { this.#replies.set(id, resolve) })
    this.push({ id, method, params })
    return replied
  }

  /** 推一条 `session/event`。 */
  event(type: string, payload: Record<string, unknown> = {}, extra: Record<string, unknown> = {}): void {
    this.push({ method: 'session/event', params: { type, payload, sessionId: SESSION_ID, deliveryKind: 'desktop-continuous', ...extra } })
  }

  /** 推一行原文（含非协议行）。 */
  push(message: Written | string): void {
    this.#emitLine(typeof message === 'string' ? message : JSON.stringify(message))
  }

  #emitLine(line: string): void {
    const waiter = this.#waiters.shift()
    if (waiter !== undefined) waiter({ value: line, done: false })
    else this.#lines.push(line)
  }

  readonly lines: AsyncIterable<string> = {
    [Symbol.asyncIterator]: () => ({
      next: (): Promise<IteratorResult<string>> => {
        const line = this.#lines.shift()
        if (line !== undefined) return Promise.resolve({ value: line, done: false })
        if (this.#exited) return Promise.resolve({ value: undefined as never, done: true })
        return new Promise(resolve => { this.#waiters.push(resolve) })
      },
    }),
  }

  readonly #stderrLines: string[] = []
  readonly #stderrWaiters: ((r: IteratorResult<string>) => void)[] = []

  /** 写一行 stderr（真实运行时启动失败时原因只在这里，BUG-20261010003）。 */
  pushStderr(line: string): void {
    const waiter = this.#stderrWaiters.shift()
    if (waiter !== undefined) waiter({ value: line, done: false })
    else this.#stderrLines.push(line)
  }

  readonly stderr: AsyncIterable<string> = {
    [Symbol.asyncIterator]: () => ({
      next: (): Promise<IteratorResult<string>> => {
        const line = this.#stderrLines.shift()
        if (line !== undefined) return Promise.resolve({ value: line, done: false })
        if (this.#exited) return Promise.resolve({ value: undefined as never, done: true })
        return new Promise(resolve => { this.#stderrWaiters.push(resolve) })
      },
    }),
  }

  /** 关 stdin 时是否自行退出（真实运行时如此；空闲超时的强杀路径测试用 false）。 */
  exitsOnStdinEnd = true

  endStdin(): void {
    this.stdinEnded = true
    if (this.exitsOnStdinEnd) queueMicrotask(() => { this.kill(0) })
  }

  async terminate(): Promise<void> {
    this.terminated += 1
    this.kill(null)
  }

  /** 进程退出（被杀 / 崩溃）。 */
  kill(code: number | null): void {
    if (this.#exited) return
    this.#exited = true
    for (const waiter of this.#waiters.splice(0)) waiter({ value: undefined as never, done: true })
    for (const waiter of this.#stderrWaiters.splice(0)) waiter({ value: undefined as never, done: true })
    this.#resolveExit({ code })
  }

  /** 客户端发出的某方法的全部请求。 */
  requests(method: string): Written[] {
    return this.written.filter(m => m.method === method)
  }
}

/** 读一份门前探针证据里的全部 wire 报文（`direction` 为 in / out）。 */
export function evidenceWire(name: string): { direction: string; message: Written }[] {
  const text = readFileSync(new URL(`../fixtures/evidence/${name}`, import.meta.url), 'utf8')
  const out: { direction: string; message: Written }[] = []
  for (const line of text.split('\n')) {
    if (line.trim().length === 0) continue
    const record = JSON.parse(line) as { record?: string; direction?: string; payload?: string }
    if (record.record !== 'wire' || typeof record.payload !== 'string') continue
    try { out.push({ direction: record.direction ?? '', message: JSON.parse(record.payload) as Written }) } catch { /* 截断的报文 */ }
  }
  return out
}

/** 证据里客户端收到的全部 `session/event` 载荷。 */
export function evidenceEvents(name: string): Record<string, unknown>[] {
  return evidenceWire(name).filter(w => w.direction === 'in' && w.message.method === 'session/event').map(w => w.message.params ?? {})
}

/** 等到条件成立（轮询，最多 `ms`）。 */
export async function until(check: () => boolean, ms = 2000): Promise<void> {
  const deadline = Date.now() + ms
  while (!check()) {
    if (Date.now() > deadline) throw new Error('等待超时')
    await new Promise(resolve => setTimeout(resolve, 5))
  }
}
