/**
 * F008 T014 真实 `zcode-app-cli app-server` 冒烟的夹具：一轮的驱动（边收事件边按剧本应答审批与提问）、
 * 成员进程的只读观测（经 /proc 找到本次拉起的 app-server，读 cmdline / environ——只在测试里做，用来核验隔离，不是产品路径）、
 * 用户 zcode 配置的哈希（静默失效 #17：冒烟前后必须一致）。
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, readlinkSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

import type { ExecutorEvent, InputAnswer } from '@qiaozhi/orkest-contracts'
import { ZCODE_RUNTIME_PREFERENCES } from '@qiaozhi/orkest-executor-zcode'
import type { ZcodeAdapter } from '@qiaozhi/orkest-executor-zcode'

import { ZCODE_TIMEOUTS, ZcodeClient, resolveZcodeLaunch } from './zcode-client.ts'

import { EventReader } from './opencode-smoke.ts'

export { EventReader, untilReady } from './opencode-smoke.ts'

type ZcodeSession = Awaited<ReturnType<ZcodeAdapter['open']>>
type InputRequest = Extract<ExecutorEvent, { kind: 'input_request' }>

/** 一轮的剧本：审批怎么答、提问怎么答（可延迟，用来覆盖运行时的重发去重）。 */
export interface ZcodeTurnScript {
  readonly onApproval?: (event: Extract<ExecutorEvent, { kind: 'approval_request' }>) => 'allow' | 'deny'
  readonly onInput?: (event: InputRequest) => Omit<InputAnswer, 'requestId'>
  /** 收到可应答提问后等多久再答（毫秒；运行时按 1s / 2s / 4s 重发）。 */
  readonly inputDelayMs?: number
  readonly timeoutMs?: number
}

/** 一轮观测到的事实。 */
export interface TurnRun {
  readonly events: ExecutorEvent[]
  readonly text: string
  readonly errors: readonly string[]
  readonly finished: boolean
  /** 本轮从发出到 `turn_completed` / 终止 status 的耗时（毫秒）。 */
  readonly elapsedMs: number
}

/** 从会话迭代器收一轮（到见过 running 之后的 idle / exited 为止），审批与提问按剧本应答。 */
export async function driveTurn(session: ZcodeSession, reader: EventReader, script: ZcodeTurnScript = {}): Promise<TurnRun> {
  const events: ExecutorEvent[] = []
  const started = Date.now()
  // 缺省 600s：小于适配器的单轮空闲超时（900s），但足够一轮带工具的回答。
  const deadline = started + (script.timeoutMs ?? 600_000)
  let finished = false
  while (Date.now() < deadline) {
    const next = await reader.next(deadline - Date.now())
    if (next === 'timeout' || next.done === true) break
    const event = next.value
    events.push(event)
    if (event.kind === 'approval_request') {
      await session.approve({ requestId: event.requestId, decision: script.onApproval?.(event) ?? 'deny' })
    }
    if (event.kind === 'input_request' && event.answerable !== false) {
      const answer = script.onInput?.(event) ?? { action: 'decline' as const }
      const delay = script.inputDelayMs ?? 0
      // 延迟作答期间继续收事件（重发应被适配器去重，不再产生 input_request）。
      setTimeout(() => { void session.answerInput({ requestId: event.requestId, ...answer }).catch(() => undefined) }, delay)
    }
    if (event.kind === 'status' && ['idle', 'exited'].includes(event.state) && events.some(e => e.kind === 'status' && e.state === 'running')) {
      finished = true
      break
    }
  }
  if (finished) events.push(...await drainFor(reader, 1_500))
  return {
    events,
    text: events.filter(e => e.kind === 'text').map(e => (e as { delta: string }).delta).join(''),
    errors: events.filter(e => e.kind === 'error').map(e => `${(e as { code: string }).code}: ${(e as { message: string }).message}`),
    finished,
    elapsedMs: Date.now() - started,
  }
}

async function drainFor(reader: EventReader, ms: number): Promise<ExecutorEvent[]> {
  const out: ExecutorEvent[] = []
  const deadline = Date.now() + ms
  for (;;) {
    const remaining = deadline - Date.now()
    if (remaining <= 0) return out
    const next = await reader.next(remaining)
    if (next === 'timeout' || next.done === true) return out
    out.push(next.value)
  }
}

/** 本机上 cwd 为 `workspace`、带私有库变量的 `zcode app-server` 进程（测试里只读观测用）。 */
export interface MemberProcess {
  readonly pid: number
  readonly argv: readonly string[]
  readonly env: Readonly<Record<string, string>>
}

export function findMembers(workspace: string): MemberProcess[] {
  const out: MemberProcess[] = []
  for (const entry of readdirSync('/proc')) {
    if (!/^\d+$/u.test(entry)) continue
    try {
      const argv = readFileSync(`/proc/${entry}/cmdline`, 'utf8').split('\0').filter(Boolean)
      if (!argv.includes('app-server') || readlinkSync(`/proc/${entry}/cwd`) !== workspace) continue
      const env = Object.fromEntries(readFileSync(`/proc/${entry}/environ`, 'utf8').split('\0').filter(Boolean).map(kv => [kv.slice(0, kv.indexOf('=')), kv.slice(kv.indexOf('=') + 1)]))
      out.push({ pid: Number(entry), argv, env })
    } catch {
      /* 进程已退出或无权读 */
    }
  }
  return out
}

/** 用户 zcode 配置文件的 sha256（文件不在返回 'absent'）。 */
export function zcodeConfigHash(home: string = homedir()): string {
  const path = join(home, '.zcode', 'cli', 'config.json')
  return existsSync(path) ? createHash('sha256').update(readFileSync(path)).digest('hex') : 'absent'
}

/** 轮次里出现过的工具名（`tool_use` 的 name）。 */
export function toolNames(run: TurnRun | undefined): string[] {
  return (run?.events ?? []).filter(e => e.kind === 'tool_use').map(e => (e as { name: string }).name)
}

/** 模型服务不可达（环境阻塞，非产品缺陷）时给出原因。 */
export function modelServiceBlocked(run: TurnRun | undefined): string | undefined {
  if (run === undefined) return '这一轮没有跑'
  if (run.text.length === 0 && run.errors.some(e => /connect|network|fetch failed|ECONN|quota|额度|rate limit|429/iu.test(e))) {
    return `模型服务不可达或额度不足（环境阻塞，非产品缺陷）：${run.errors.join(' | ')}`
  }
  return undefined
}

/**
 * 不经产品适配器的裸 app-server 客户端（门前探针的 `ZcodeClient`）：只用来**布置**隔离冒烟的场景——往成员私有库里种一个
 * 「别的会话」、跑不带 denylist 的正对照、列默认库的会话。它不是被测对象，判定只取产品成员的事件。
 */
export class RawZcode {
  readonly inbound: string[] = []
  readonly #client: ZcodeClient
  readonly #cwd: string
  #ended = new Set<string>()

  private constructor(client: ZcodeClient, cwd: string) {
    this.#client = client
    this.#cwd = cwd
  }

  static open(cwd: string, env?: Record<string, string>): RawZcode | undefined {
    const launch = resolveZcodeLaunch()
    if (launch === undefined) return undefined
    let self: RawZcode | undefined
    const client = new ZcodeClient({
      launch, cwd, ...(env === undefined ? {} : { env }),
      onMessage: (message, direction) => {
        if (direction !== 'in' || self === undefined) return
        self.inbound.push(JSON.stringify(message))
        const params = message.params as { type?: string; sessionId?: string } | undefined
        if (message.method === 'session/event' && (params?.type === 'turn.completed' || params?.type === 'turn.failed') && params.sessionId !== undefined) self.#ended.add(params.sessionId)
      },
    })
    client.onReverseRequest(message => (message.method === 'session/requestRuntimePreferences'
      ? { result: ZCODE_RUNTIME_PREFERENCES }
      : { error: { code: -32601, message: 'smoke fixture: unhandled' } }))
    self = new RawZcode(client, cwd)
    return self
  }

  /** 建会话并订阅；`extra` 原样并入 `session/create`（正对照不带 denylist）。 */
  async create(extra: Record<string, unknown> = {}): Promise<string> {
    const created = await this.#client.request('session/create', { workspace: { workspaceKey: this.#cwd, workspacePath: this.#cwd }, mode: 'build', ...extra }, ZCODE_TIMEOUTS.createMs)
    const sessionId = String((created.result as { session?: { sessionId?: string } } | undefined)?.session?.sessionId ?? '')
    if (sessionId.length === 0) throw new Error(`裸客户端 session/create 失败：${JSON.stringify(created.error)}`)
    await this.#client.request('session/subscribe', { sessionId, deliveryKind: 'desktop-continuous' }, ZCODE_TIMEOUTS.readMs)
    return sessionId
  }

  /** 发一轮并等它结束；返回这一轮期间收到的全部报文（JSON 文本）。 */
  async send(sessionId: string, content: string, extra: Record<string, unknown> = {}): Promise<string> {
    const from = this.inbound.length
    this.#ended.delete(sessionId)
    await this.#client.request('session/send', { sessionId, content, ...extra }, ZCODE_TIMEOUTS.readMs)
    const deadline = Date.now() + ZCODE_TIMEOUTS.turnMs
    while (!this.#ended.has(sessionId) && Date.now() < deadline) await new Promise(resolve => { setTimeout(resolve, 300) })
    return this.inbound.slice(from).join('\n')
  }

  async listSessionIds(): Promise<string[]> {
    const listed = await this.#client.request('session/list', { limit: 500 }, ZCODE_TIMEOUTS.readMs)
    return ((listed.result as { sessions?: { sessionId?: string }[] } | undefined)?.sessions ?? []).map(entry => String(entry.sessionId))
  }

  shutdown(): Promise<void> {
    return this.#client.shutdown()
  }
}
