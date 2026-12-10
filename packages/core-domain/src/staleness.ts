/**
 * T007 — staleness 判定（spec FR-008 / TR-002；design §5「staleness」、DQ-002）。
 *
 * 执行事实在 CLI 自己的会话里，`domain/changed` 只在进程内：dsh 与 CLI 任一方先走，
 * 未经处理的 `running` 会一直挂着（system-design §3.5）。本函数只回答「该不该置 `unknown`」，
 * 置位与探测由服务层做。
 */
import type { ObservedState } from './model.ts'

/** 60 秒：覆盖一次正常的模型轮次停顿，又不让幽灵状态挂太久（DQ-002）。 */
export const STALENESS_THRESHOLD_MS = 60_000

const ELIGIBLE: readonly ObservedState[] = ['starting', 'running', 'waiting_approval', 'waiting_input']

export interface StalenessInput {
  readonly observedState: ObservedState
  /** ISO 时间；不可解析（记录损坏）时按已超时处理——宁可多一次探测，也不留幽灵状态。 */
  readonly lastObservedAt: string
  readonly nowMs: number
  /** F002 `sessionAlive` 的结论。 */
  readonly reachable: boolean
  readonly thresholdMs?: number
}

/** 非终态 ExecutionRef 超过阈值未被观测 **且** 会话不可达 → 应置 `unknown`（不是 `failed`）。 */
export function isStale(input: StalenessInput): boolean {
  if (!ELIGIBLE.includes(input.observedState) || input.reachable) return false
  const lastMs = Date.parse(input.lastObservedAt)
  if (Number.isNaN(lastMs)) return true
  return input.nowMs - lastMs > (input.thresholdMs ?? STALENESS_THRESHOLD_MS)
}
