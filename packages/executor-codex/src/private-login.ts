/** F054 FR-002 / UX-001: host-managed device login shared by browser and terminal. */
import { randomBytes } from 'node:crypto'
import type { LocalRunner } from '@qiaozhi/orkest-runner-local'
import type { CodexLoginOutcome, CodexLoginReply, CodexLoginRequest } from '@qiaozhi/orkest-contracts'

import { assertPrivateHome } from './account.ts'
import { INITIALIZED_METHOD, initializeParams } from './frames.ts'
import { asRecord } from './json.ts'
import { CODEX_TIMEOUTS, CodexConnection } from './protocol.ts'
import type { PrivateLaunch } from './private-account.ts'
import { CodexTerminalTickets } from './terminal-tickets.ts'

const DEVICE_LOGIN_MS = 15 * 60_000
type Challenge = Extract<CodexLoginReply, { kind: 'challenge' }>
const failed = (reason: string): CodexLoginOutcome => ({ kind: 'failed', reason })

interface LoginOptions {
  readonly executorId: string
  readonly runner: LocalRunner
  readonly prepare: () => Promise<PrivateLaunch>
  readonly checkHost: () => Promise<unknown>
  readonly current: () => boolean
  readonly changed: () => void
}

interface Attempt {
  readonly id: string
  readonly owner: string
  readonly expiresAt: number
  readonly done: Promise<CodexLoginOutcome>
  readonly finish: (result: CodexLoginOutcome) => void
  timer?: ReturnType<typeof setTimeout>
  connection?: CodexConnection
  loginId?: string
  outcome?: CodexLoginOutcome
  detach?: () => void
}

export class CodexPrivateLogin {
  readonly #options: LoginOptions
  readonly #tickets: CodexTerminalTickets
  #active: Attempt | undefined
  #closed = false

  constructor(options: LoginOptions) {
    this.#options = options
    this.#tickets = new CodexTerminalTickets({
      current: () => this.#current(),
      begin: async (owner, signal) => {
        const reply = await this.#begin(owner, signal)
        return { reply, ...(reply.kind === 'challenge' && this.#active?.id === reply.attemptId ? { done: this.#active.done } : {}) }
      },
    })
  }

  #current(): boolean { return !this.#closed && this.#options.current() }

  async handle(request: CodexLoginRequest, owner: string, signal?: AbortSignal): Promise<CodexLoginReply> {
    if (request.executorId !== this.#options.executorId || !this.#current()) return failed('Codex 账号已移除或换代')
    if (request.kind === 'begin') return this.#begin(owner, signal)
    if (request.kind === 'terminal') {
      try {
        await this.#options.checkHost()
        return await this.#tickets.issue(owner)
      } catch {
        return failed('当前终端和 Codex 执行宿主无法用本地票据连接')
      }
    }
    const attempt = this.#active
    if (attempt === undefined || !('attemptId' in request) || attempt.id !== request.attemptId || attempt.owner !== owner) return failed('登录请求不存在或已失效')
    if (request.kind === 'cancel') this.#finish(attempt, failed('已取消 Codex 登录'), true)
    return attempt.outcome ?? { kind: 'pending' }
  }

  async #begin(owner: string, signal?: AbortSignal): Promise<Challenge | CodexLoginOutcome> {
    if (!this.#current() || signal?.aborted === true) return failed('登录请求已失效')
    if (this.#active !== undefined && this.#active.outcome === undefined) return failed('这个 Codex 账号已有登录正在进行')
    let finish!: Attempt['finish']
    const done = new Promise<CodexLoginOutcome>(resolve => { finish = resolve })
    const attempt: Attempt = { owner, id: randomBytes(20).toString('hex'), expiresAt: Date.now() + DEVICE_LOGIN_MS, done, finish }
    this.#active = attempt
    const cancel = () => this.#finish(attempt, failed('登录请求已断开'), true)
    signal?.addEventListener('abort', cancel, { once: true })
    attempt.detach = () => { signal?.removeEventListener('abort', cancel) }
    attempt.timer = setTimeout(() => this.#finish(attempt, failed('Codex 登录已超时'), true), DEVICE_LOGIN_MS)
    attempt.timer.unref?.()
    try {
      const launch = await this.#options.prepare()
      if (!this.#current() || attempt.outcome !== undefined) return attempt.outcome ?? failed('登录请求已失效')
      const process = this.#options.runner.spawn(launch.spec)
      const early = new Map<string, boolean>()
      const connection = new CodexConnection({ process, hooks: {
        onNotification: (method, params) => {
          if (method === 'account/updated' && this.#current()) this.#options.changed()
          if (method !== 'account/login/completed' || !this.#current() || attempt.outcome !== undefined) return
          const { loginId, success } = asRecord(params)
          if (typeof loginId !== 'string' || typeof success !== 'boolean') return
          if (attempt.loginId === undefined) { if (early.size < 8) early.set(loginId, success) }
          else if (attempt.loginId === loginId) this.#complete(attempt, success)
        },
        onServerRequest: (id, _method) => { connection.respondError(id, -32601, '登录进程不接受服务端请求') },
        onUnparsed: () => undefined,
        onExit: () => { this.#finish(attempt, failed('Codex 授权进程已退出')) },
      } })
      attempt.connection = connection
      connection.start()
      const initialization = await connection.request('initialize', initializeParams(), CODEX_TIMEOUTS.handshakeMs)
      assertPrivateHome(initialization, launch.home, this.#options.executorId)
      if (!this.#current() || attempt.outcome !== undefined) return attempt.outcome ?? failed('登录请求已失效')
      connection.notify(INITIALIZED_METHOD)
      const value = asRecord(await connection.request('account/login/start', { type: 'chatgptDeviceCode' }))
      const { loginId, verificationUrl, userCode } = value
      if (typeof loginId !== 'string' || loginId === '' || value.type !== 'chatgptDeviceCode' || typeof verificationUrl !== 'string' || !validVerificationUrl(verificationUrl) || typeof userCode !== 'string' || !/^[a-z0-9-]{1,32}$/iu.test(userCode)) {
        throw new Error('Codex 未返回有效的官方设备码')
      }
      attempt.loginId = loginId
      const completed = early.get(loginId)
      if (completed !== undefined) this.#complete(attempt, completed)
      if (attempt.outcome !== undefined) return attempt.outcome
      return { kind: 'challenge', attemptId: attempt.id, verificationUrl, userCode, expiresAt: attempt.expiresAt }
    } catch (error) {
      const reason = attempt.connection === undefined && error instanceof Error ? error.message : 'Codex 未能启动设备码登录'
      this.#finish(attempt, failed(reason), true)
      return attempt.outcome ?? failed(reason)
    }
  }

  #complete(attempt: Attempt, success: boolean): void {
    this.#finish(attempt, success ? { kind: 'complete' } : failed('ChatGPT 授权未完成'))
  }

  #finish(attempt: Attempt, outcome: CodexLoginOutcome, cancel = false): void {
    if (attempt.outcome !== undefined) return
    attempt.outcome = outcome
    clearTimeout(attempt.timer)
    attempt.detach?.()
    attempt.finish(outcome)
    const connection = attempt.connection
    if (connection !== undefined) {
      const close = () => connection.close().catch(() => undefined)
      if (cancel && attempt.loginId !== undefined) void connection.request('account/login/cancel', { loginId: attempt.loginId }, 500).then(close, close)
      else void close()
    }
    if (this.#current()) this.#options.changed()
  }

  async close(): Promise<void> {
    this.#closed = true
    if (this.#active !== undefined) this.#finish(this.#active, failed('Codex 账号已移除'), true)
    await this.#tickets.close()
  }
}

function validVerificationUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return url.origin === 'https://auth.openai.com' && url.username === '' && url.password === ''
  } catch { return false }
}
