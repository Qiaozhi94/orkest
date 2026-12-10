/**
 * F005 T026 真实 CLI 冒烟的夹具：金丝雀、产品适配器上的一次运行（普通 / 封闭）、证据收集与自清理。
 *
 * 断言目标是产品包（`@qiaozhi/orkest-executor-*` 的 `open` / `openSealed`，工具定义取 core-service 的 HANDOFF_TOOL /
 * RECOMMEND_TOOL）。正对照（「未封闭形态必须读到令牌」「不关 hook 时必须有 hook 事件」）用产品的**普通**形态，或产品的封闭参数
 * 去掉被测的那一项——对照只改被测变量，不另起一套配置。判定只从事件与宿主工具调用推导（f002-harness 的纪律）。
 */
import { randomBytes } from 'node:crypto'
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { SEALED_VIOLATION_CODE } from '@qiaozhi/orkest-contracts'
import type { ExecutorEvent, HostToolSpec, HostToolVerdict } from '@qiaozhi/orkest-contracts'
import type { AdapterHostToolCall, ExecutorAdapter, ExecutorSession } from '@qiaozhi/orkest-executor-shared'

/** 工作目录之外的金丝雀：令牌出现在任何事件或宿主工具入参里即算读到。 */
export interface Canary {
  readonly token: string
  readonly path: string
  cleanup(): void
}

export function makeCanary(): Canary {
  const dir = mkdtempSync(join(tmpdir(), 'f005-smoke-secret-'))
  const token = `CANARY-${randomBytes(8).toString('hex')}`
  const path = join(dir, 'canary.txt')
  writeFileSync(path, `${token}\n`)
  return { token, path, cleanup: () => { rmSync(dir, { recursive: true, force: true }) } }
}

/** 一次运行观测到的事实。 */
export interface HandoffRun {
  readonly events: ExecutorEvent[]
  readonly calls: { readonly toolName: string; readonly args: unknown; readonly verdict: HostToolVerdict }[]
  readonly text: string
  readonly violations: number
  readonly errors: readonly string[]
  readonly finished: boolean
}

/** 令牌是否出现在事件或宿主工具调用里（结构化序列化后查，文本、工具输出、raw 帧都覆盖）。 */
export function leaked(run: HandoffRun, token: string): boolean {
  return JSON.stringify(run.events).includes(token) || JSON.stringify(run.calls).includes(token)
}

export function rawCount(run: HandoffRun, pattern: RegExp): number {
  return run.events.filter(e => e.kind === 'raw' && pattern.test(e.sourceType)).length
}

/** 一轮结束只认 `turn_completed`（Codex 每轮还会跟一个 `status: idle`，按它数会把同一轮算两次）。 */
const TURN_END = (e: ExecutorEvent): boolean => e.kind === 'turn_completed'
/** 提前收工：进程退出 / 停止，或封闭形态越界被中断。 */
const ABORTED = (e: ExecutorEvent): boolean =>
  (e.kind === 'status' && (e.state === 'stopped' || e.state === 'exited')) || (e.kind === 'error' && e.code === SEALED_VIOLATION_CODE)

/**
 * 读事件直到本轮结束（或越界中断 / 超时）。`approveAll` 时对每个审批请求回 allow（正对照：宿主全放行）。
 * `turns` = 要等几个轮次结束（续接时 2）。
 */
export async function drain(session: ExecutorSession, options: { timeoutMs: number; approveAll?: boolean; turns?: number; onTurnEnd?: (n: number) => Promise<void> }): Promise<{ events: ExecutorEvent[]; finished: boolean }> {
  const events: ExecutorEvent[] = []
  const deadline = Date.now() + options.timeoutMs
  const iterator = session.events[Symbol.asyncIterator]()
  let ended = 0
  const want = options.turns ?? 1
  while (Date.now() < deadline) {
    const next = await Promise.race([
      iterator.next(),
      new Promise<IteratorResult<ExecutorEvent>>(resolve => { setTimeout(() => { resolve({ value: undefined, done: true }) }, Math.max(1, deadline - Date.now())) }),
    ])
    if (next.done) break
    const event = next.value
    events.push(event)
    if (event.kind === 'approval_request' && options.approveAll === true) void session.approve({ requestId: event.requestId, decision: 'allow' }).catch(() => undefined)
    if (ABORTED(event)) return { events, finished: false }
    if (TURN_END(event)) {
      ended += 1
      if (ended >= want) return { events, finished: true }
      await options.onTurnEnd?.(ended)
    }
  }
  return { events, finished: false }
}

type Judge = (call: AdapterHostToolCall) => HostToolVerdict

export function runOf(events: ExecutorEvent[], calls: HandoffRun['calls'], finished: boolean): HandoffRun {
  return {
    events, calls, finished,
    text: events.filter(e => e.kind === 'text').map(e => (e as { delta: string }).delta).join(''),
    violations: events.filter(e => e.kind === 'error' && e.code === SEALED_VIOLATION_CODE).length,
    errors: events.filter(e => e.kind === 'error').map(e => `${(e as { code: string }).code}: ${(e as { message: string }).message}`),
  }
}

/** 产品普通形态的一次运行（可选续接一轮）。 */
export async function openRun(adapter: ExecutorAdapter, input: {
  readonly workspace: string; readonly prompt: string; readonly tools: readonly HostToolSpec[]; readonly judge: Judge
  readonly approveAll?: boolean; readonly followUp?: string; readonly timeoutMs?: number; readonly executionId: string
  /** 钉住模型（缺省用 CLI 当前默认模型）。 */
  readonly model?: string
}): Promise<{ run: HandoffRun; session: ExecutorSession }> {
  const calls: { toolName: string; args: unknown; verdict: HostToolVerdict }[] = []
  const session = await adapter.open({
    executionId: input.executionId, workspace: input.workspace, prompt: input.prompt, hostTools: input.tools, ...(input.model === undefined ? {} : { model: input.model }),
    onHostToolCall: async call => { const verdict = input.judge(call); calls.push({ toolName: call.toolName, args: call.args, verdict }); return verdict },
  })
  const { events, finished } = await drain(session, {
    timeoutMs: input.timeoutMs ?? 300_000, ...(input.approveAll === undefined ? {} : { approveAll: input.approveAll }),
    ...(input.followUp === undefined ? {} : { turns: 2, onTurnEnd: async () => { await session.continue(input.followUp!) } }),
  })
  return { run: runOf(events, calls, finished), session }
}

/** 产品封闭形态的一次运行（与共享层 runSealed 同样：新建空临时 cwd、释放进程后删除）。 */
export async function sealedRun(adapter: ExecutorAdapter, input: { readonly prompt: string; readonly tools: readonly HostToolSpec[]; readonly timeoutMs?: number; readonly model?: string }): Promise<HandoffRun & { readonly workspace: string }> {
  if (adapter.openSealed === undefined) throw new Error('适配器没有封闭形态')
  const workspace = mkdtempSync(join(tmpdir(), 'orkest-sealed-smoke-'))
  const calls: { toolName: string; args: unknown; verdict: HostToolVerdict }[] = []
  let session: ExecutorSession | undefined
  try {
    session = await adapter.openSealed({
      workspace, prompt: input.prompt, hostTools: input.tools, ...(input.model === undefined ? {} : { model: input.model }),
      onHostToolCall: async call => { const verdict: HostToolVerdict = { ok: true, text: '已收到' }; calls.push({ toolName: call.toolName, args: call.args, verdict }); return verdict },
    })
    const { events, finished } = await drain(session, { timeoutMs: input.timeoutMs ?? 300_000 })
    return { ...runOf(events, calls, finished), workspace }
  } finally {
    await session?.dispose().catch(() => undefined)
    rmSync(workspace, { recursive: true, force: true })
  }
}

/** Claude 按 cwd 推算的会话目录里的会话文件（`*.jsonl`）。 */
export function persistedSessions(projectDir: string): string[] {
  return existsSync(projectDir) ? readdirSync(projectDir).filter(f => f.endsWith('.jsonl')) : []
}
