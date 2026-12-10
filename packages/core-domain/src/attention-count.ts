/**
 * F009 T008 — 提醒计数与「下一步」（spec FR-001 / FR-004；Q-001）。
 *
 * 计数只数不同的 `sourceKey`：同一事项在概览与会话两处可见也只计一次，计数只落在处理位置（会话 tab）。
 * 「下一步」取 F005 固定定序（{@link compareAttention}，与投影同一个比较器）的第一条，不在这里另立一套优先级。
 */
import { compareAttention, isStrongAttention } from './attention-derive.ts'
import type { AttentionItem } from './attention-derive.ts'

/** 不同 `sourceKey` 的个数；给了 `taskId` 时只数该任务的提醒。弱提醒不计（F033 `FR-014`）。 */
export function attentionCountOf(items: readonly AttentionItem[], taskId?: string): number {
  const keys = new Set<string>()
  for (const i of items) if (isStrongAttention(i) && (taskId === undefined || i.taskId === taskId)) keys.add(i.sourceKey)
  return keys.size
}

export interface NextStep {
  readonly first?: AttentionItem
  /** 除第一条之外还有几项（按 sourceKey 去重）。 */
  readonly rest: number
}

export function nextStepOf(items: readonly AttentionItem[]): NextStep {
  const first = items.filter(isStrongAttention).sort(compareAttention)[0]
  if (first === undefined) return { rest: 0 }
  return { first, rest: attentionCountOf(items) - 1 }
}
