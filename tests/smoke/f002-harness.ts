/**
 * F002 真实 CLI 冒烟的共同底座（T101–T104 / AC-001、AC-002、AC-006、AC-007）。
 *
 * 三条纪律（沿用 F001 的教训）：
 * 1. **断言目标必须是产品包**（`@qiaozhi/orkest-executor-*`），不是 `spikes/**`；
 * 2. **verdict 由事件证据推导**，不得由常量赋值（F001 检视 `verdict-not-derived-from-evidence`）；
 * 3. 未安装 / 未登录时**明确跳过并写明原因**，不得视为通过；失败样本（额度 / 登录）
 *    不得计入健康基线。
 */

import { Context } from '@deepseek-ai/cordis'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import { createLocalRunner, type LocalRunner } from '@qiaozhi/orkest-runner-local'
import { isExecutorEvent } from '@qiaozhi/orkest-contracts'
import type { ExecutorEvent, TokenUsage } from '@qiaozhi/orkest-contracts'
import type { ExecutorSession } from '@qiaozhi/orkest-executor-shared'

/** 真实 CLI 冒烟默认关闭（省额度）；`pnpm run ci:local` 会设 ORKEST_SMOKE=1。 */
export const SMOKE_ENABLED = process.env.ORKEST_SMOKE === '1'

/** 跳过原因（必须写明，不得静默）。 */
export const SMOKE_DISABLED_REASON = '未设 ORKEST_SMOKE=1：真实 CLI 冒烟默认跳过（省额度；ci:local 会开启）'

/** 三值判定：`undefined` 表示「没跑到」，必须落「未验证」。 */
export type Verdict = '成立' | '不成立' | '未验证'

/** 由观测事实推导三值判定（不得常量赋值）。 */
export function verdict(observed: boolean | undefined): Verdict {
  if (observed === undefined) return '未验证'
  return observed ? '成立' : '不成立'
}

/** 冒烟环境：最小 Cordis 容器 + 本机 provider 上的 runner。 */
export interface SmokeEnv {
  readonly runner: LocalRunner
  readonly ctx: Context
  dispose(): Promise<void>
}

/** 造一个真实的 runner（进程经 `ctx.subprocess`，与产品路径一致）。 */
export function makeRunner(runtimeId = 'local-smoke'): SmokeEnv {
  const ctx = new Context()
  const runtime = new LocalSubprocessRuntime(ctx)
  const runner = createLocalRunner(runtime as never, { runtimeId })
  return {
    runner,
    ctx,
    dispose: async () => { await runner.disposeAll() },
  }
}

/** 一次冒烟观测到的全部事实（判定只能从这里推导）。 */
export interface RunEvidence {
  readonly events: ExecutorEvent[]
  readonly visibleKinds: string[]
  readonly text: string
  readonly thinking: string
  readonly toolUses: readonly { callId: string; name: string }[]
  readonly toolResults: number
  readonly approvals: readonly { requestId: string; approvalKind: string }[]
  readonly turnCompleted: boolean
  readonly usage?: TokenUsage
  readonly errors: readonly string[]
  /** 首个可见事件距受理的毫秒数（执行器层首响口径）。 */
  readonly firstVisibleElapsedMs?: number
  /** 是否观察到进程拉起与握手就绪的 status 事件（遥测分段的依据）。 */
  readonly sawStarting: boolean
  readonly sawReady: boolean
  /** CLI 侧会话标识（续接与接管要用）。 */
  readonly cliSessionId?: string
  /** 事件是否全部通过统一流守卫（原生帧泄漏即缺陷）。 */
  readonly allEventsUnified: boolean
}

/** 从事件数组推导证据（纯函数，可离线回归）。 */
export function evidenceOf(events: readonly ExecutorEvent[]): RunEvidence {
  const text = events.filter(e => e.kind === 'text').map(e => (e as { delta: string }).delta).join('')
  const thinking = events.filter(e => e.kind === 'thinking').map(e => (e as { delta: string }).delta).join('')
  const first = events.find(e => e.kind !== 'status' && e.kind !== 'raw')
  const completed = events.find(e => e.kind === 'turn_completed')
  const statusWithSession = events.find(
    e => e.kind === 'status' && (e as { sessionId?: string }).sessionId !== undefined,
  )
  return {
    events: [...events],
    visibleKinds: [...new Set(events.filter(e => e.kind !== 'status' && e.kind !== 'raw').map(e => e.kind))],
    text,
    thinking,
    toolUses: events.filter(e => e.kind === 'tool_use').map(e => {
      const item = e as { callId: string; name: string }
      return { callId: item.callId, name: item.name }
    }),
    toolResults: events.filter(e => e.kind === 'tool_result').length,
    approvals: events.filter(e => e.kind === 'approval_request').map(e => {
      const item = e as { requestId: string; approvalKind: string }
      return { requestId: item.requestId, approvalKind: item.approvalKind }
    }),
    turnCompleted: completed !== undefined,
    ...(completed === undefined ? {} : { usage: (completed as { usage?: TokenUsage }).usage }),
    errors: events.filter(e => e.kind === 'error').map(e => {
      const item = e as { code: string; message: string }
      return `${item.code}: ${item.message}`
    }),
    ...(first === undefined ? {} : { firstVisibleElapsedMs: first.elapsedMs }),
    sawStarting: events.some(e => e.kind === 'status' && (e as { state: string }).state === 'starting'),
    sawReady: events.some(e => e.kind === 'status' && (e as { state: string }).state === 'ready'),
    ...(statusWithSession === undefined
      ? {}
      : { cliSessionId: (statusWithSession as { sessionId?: string }).sessionId as string }),
    allEventsUnified: events.every(isExecutorEvent),
  }
}

/** 收事件直到满足条件或超时；返回全部已收事件。 */
export async function collect(
  session: ExecutorSession,
  options: { timeoutMs?: number; until?: (events: readonly ExecutorEvent[]) => boolean } = {},
): Promise<ExecutorEvent[]> {
  const events: ExecutorEvent[] = []
  const timeoutMs = options.timeoutMs ?? 180_000
  const deadline = Date.now() + timeoutMs
  const iterator = session.events[Symbol.asyncIterator]()
  while (Date.now() < deadline) {
    // 每轮的超时计时器用完即清：事件先到时它不会自己消失，会把测试进程拖到 deadline 才退出。
    let timer: ReturnType<typeof setTimeout> | undefined
    const next = await Promise.race([
      iterator.next(),
      new Promise<IteratorResult<ExecutorEvent>>(resolve => {
        timer = setTimeout(() => { resolve({ value: undefined, done: true }) }, Math.max(1, deadline - Date.now()))
      }),
    ])
    clearTimeout(timer)
    if (next.done) break
    events.push(next.value)
    if (options.until?.(events) === true) break
  }
  return events
}

/**
 * 轮次是否已经**结束**（契约口径）：`turn_completed` / `error` / 终止类 status。
 *
 * 契约上 `error` 是终态信号之一，所以这个判据用于「结果是否可判定」；
 * 而**收集**事件时要用下面的 {@link turnFinished}——CLI 会把可重试的瞬态错误
 * （例如 codex 的 `responseStreamDisconnected: Reconnecting... 2/5`）也报成 error，
 * 拿它当收集终点会把还在自愈的轮次提前掐断。
 */
export function turnSettled(events: readonly ExecutorEvent[]): boolean {
  return events.some(event =>
    event.kind === 'turn_completed' ||
    event.kind === 'error' ||
    (event.kind === 'status' && ['idle', 'stopped', 'exited'].includes((event as { state: string }).state)))
}

/** 收集事件的终点：只认真实终态（`turn_completed` 或终止类 status），不拿瞬态 error 掐断。 */
export function turnFinished(events: readonly ExecutorEvent[]): boolean {
  return events.some(event =>
    event.kind === 'turn_completed' ||
    (event.kind === 'status' && ['idle', 'stopped', 'exited'].includes((event as { state: string }).state)))
}

/**
 * CLI 后端不可达的判据（环境阻塞，不是产品缺陷）。
 *
 * 依据必须**可外部复核**：同样的失败在不经我们代码的直接 `codex exec` 上重现
 * （本机实测：`error sending request for url (https://chatgpt.com/backend-api/ps/mcp)`
 * + `Reconnecting... 5/5`）。判据要求「零可见内容 + 全部错误都命中已知瞬态签名」，
 * 避免把真实缺陷也一起跳过。
 */
/** 后端不可达（瞬态）：重连、流断开、请求发不出去。 */
const TRANSIENT_SIGNATURE = /reconnect|responseStreamDisconnected|error sending request|transport channel closed/i

/**
 * 账号侧不可用：额度耗尽与未登录。
 *
 * 它们和「后端不可达」一样是**环境**，不是产品缺陷——F001 起的纪律就是「未安装 /
 * 未登录 / 额度耗尽一律明确跳过并写明原因，不计为通过」。漏掉它们的后果实测过：
 * 账号当日额度用尽那一刻，最终门禁整条红掉，而红的原因与被检视的代码无关
 * （检视 F002-CODE-024）。
 */
const ACCOUNT_SIGNATURE = /usageLimitExceeded|usage limit|rate.?limit|quota|not signed in|unauthorized|401|403 Request not allowed/i

export function environmentBlocked(evidence: RunEvidence | undefined): string | undefined {
  if (evidence === undefined) return undefined
  // 有真实内容就不是环境阻塞：拿它跳过会把真实缺陷一起放过。
  // **轮次是否正常关闭不能当判据**——额度耗尽时 CLI 会如实报错并关轮（检视 F002-CODE-024）。
  if (evidence.text.length > 0 || evidence.toolUses.length > 0) return undefined
  if (evidence.errors.length === 0) return undefined
  const account = evidence.errors.filter(message => ACCOUNT_SIGNATURE.test(message))
  if (account.length === evidence.errors.length) {
    return `账号侧不可用（环境阻塞，非产品缺陷）：${account.join(' | ')}；`
      + '额度 / 登录问题不计为通过，本轮记未验证'
  }
  if (!evidence.errors.every(message => TRANSIENT_SIGNATURE.test(message))) return undefined
  return `CLI 后端不可达（环境阻塞，非产品缺陷）：${evidence.errors.join(' | ')}；`
    + '同样的失败在不经适配器的直接 CLI 调用上重现，故本轮记未验证而不计为通过'
}


/** 首响分段是否可得（AC-009 / T108 的执行器层口径）。 */
export function segmentsAvailable(evidence: RunEvidence): boolean {
  return evidence.sawStarting && evidence.sawReady && evidence.firstVisibleElapsedMs !== undefined
}
