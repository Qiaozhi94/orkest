/**
 * F014 T017（spec FR-012；F008 FR-010）——Orkest 成员用量：按执行器、近 7 天（以执行开始时刻判）汇总成员会话日志里的用量。
 *
 * 只读成员会话日志（共享层映射写在 `assistant/message` 的 `data.usage`），**不读成员的私有库**；与 CLI 自己的本机用量（zcode
 * `usage/stats`，不含成员）不相加、各注口径。读不出的会话日志跳过并计数，不估算。运行时视图（T019）调用它。
 */
import type { ExecutionRef } from '@qiaozhi/orkest-core-domain'

export const MEMBER_USAGE_WINDOW_MS = 7 * 24 * 3_600_000

export interface MemberUsage {
  readonly label: string
  readonly window: string
  readonly sessions: number
  readonly turns: number
  readonly totalTokens: number
  /** 读不出的成员会话日志数；缺省 = 都读出了。 */
  readonly unreadable?: number
}

export interface MemberUsageDeps {
  readonly executions: readonly ExecutionRef[]
  readonly readSessionEvents: (sessionId: string) => Promise<readonly unknown[]>
}

/**
 * @param executorId - 执行器 id。
 * @param now - 当前时刻（epoch ms）。
 * @returns 该执行器窗口内没有任何执行时为 `undefined`。
 */
export async function memberUsageOf(deps: MemberUsageDeps, executorId: string, now: number): Promise<MemberUsage | undefined> {
  const since = now - MEMBER_USAGE_WINDOW_MS
  const sessions = new Set(deps.executions
    .filter(e => e.executor_id === executorId && e.started_at !== undefined && Date.parse(e.started_at) >= since)
    .map(e => e.executor_session_id))
  if (sessions.size === 0) return undefined
  let read = 0, unreadable = 0, turns = 0, totalTokens = 0
  for (const sessionId of sessions) {
    let events: readonly unknown[]
    try { events = await deps.readSessionEvents(sessionId) } catch { unreadable += 1; continue }
    read += 1
    const turnIds = new Set<unknown>() // 一轮可能有多条 assistant/message（每个工具步骤一条）：按轮号去重
    for (const raw of events) {
      const event = raw as { type?: unknown; data?: { turn?: unknown; usage?: { totalTokens?: unknown; inputTokens?: unknown; outputTokens?: unknown } } }
      if (event.type !== 'assistant/message') continue
      turnIds.add(event.data?.turn)
      const usage = event.data?.usage
      if (usage === undefined) continue
      const total = typeof usage.totalTokens === 'number' ? usage.totalTokens : (typeof usage.inputTokens === 'number' ? usage.inputTokens : 0) + (typeof usage.outputTokens === 'number' ? usage.outputTokens : 0)
      totalTokens += total
    }
    turns += turnIds.size
  }
  return { label: 'Orkest 成员用量（成员会话日志）', window: '7d', sessions: read, turns, totalTokens, ...(unreadable === 0 ? {} : { unreadable }) }
}
