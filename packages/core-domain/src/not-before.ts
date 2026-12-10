/**
 * `not_before` 排期（F005 FR-009；ADR-0011 修订记录第 1 条的唯一状态转移表、design §5「not_before 定时器」、DOC-077）。
 *
 * v0.1 是 L0「到点提醒」：到点检查的结论落回派工（`schedule_check` / `postponed_from` / 新 `not_before`），提醒从这些
 * 持久字段派生——重启前后一致、不补发。到点后做什么是可替换的策略（L1 换策略，不加字段）。
 */

import type { RateLimitWindow } from '@qiaozhi/orkest-contracts'

import { quotaStatusOf } from './handoff-rules.ts'

export type ScheduleCheckResult = 'recovered' | 'unreadable' | 'postponed'

export type NotBeforeOutcome =
  | { readonly result: 'not_due' }
  | { readonly result: 'recovered' }
  | { readonly result: 'unreadable' }
  | { readonly result: 'postponed'; readonly newNotBefore: number }

/**
 * 到点处理：额度已恢复 → recovered（仍是 proposed）；仍不足且有新的真实重置时间（晚于现在）→ postponed；
 * 额度读不出、不足窗口没有重置时间、或重置时间已过（读数陈旧）→ unreadable。**不估算、不静默重试**。
 */
export function notBeforeTransition(input: {
  readonly now: number
  readonly notBefore: number
  readonly rateLimits: boolean
  readonly windows?: readonly RateLimitWindow[]
}): NotBeforeOutcome {
  if (input.now < input.notBefore) return { result: 'not_due' }
  const quota = quotaStatusOf(input.rateLimits, input.windows)
  if (quota.state === 'ok') return { result: 'recovered' }
  if (quota.state === 'exhausted' && quota.resetsAt !== undefined && quota.resetsAt > input.now) {
    return { result: 'postponed', newNotBefore: quota.resetsAt }
  }
  return { result: 'unreadable' }
}

/** 派生排期提醒要读的持久字段。 */
export interface ScheduledDispatchView {
  readonly dispatch_id: string
  readonly state: string
  readonly not_before?: string
  readonly postponed_from?: string
  readonly schedule_check?: { readonly at: string; readonly result: ScheduleCheckResult }
}

/**
 * 排期提醒（design §4 派生规则表的 `schedule_due` / `schedule_postponed` 两行）：依据互斥——前者要求已过点且检查过，
 * 后者要求未到点且顺延过。过点但还没检查的短暂窗口不派生任何提醒；排期期间（未到点、未顺延）也没有，时间线的排期行已足够。
 * `source_key` 带当次 `not_before` / `postponed_from`：顺延后再到点是新 key（DOC-008）。
 */
export function scheduleAttentionOf(d: ScheduledDispatchView, now: number): { readonly code: 'schedule_due' | 'schedule_postponed'; readonly sourceKey: string } | undefined {
  if (d.state !== 'proposed' || d.not_before === undefined) return undefined
  const notBefore = Date.parse(d.not_before)
  if (now >= notBefore) {
    const check = d.schedule_check
    if (check === undefined || Date.parse(check.at) < notBefore || check.result === 'postponed') return undefined
    return { code: 'schedule_due', sourceKey: `due:${d.dispatch_id}:${d.not_before}` }
  }
  return d.postponed_from === undefined ? undefined : { code: 'schedule_postponed', sourceKey: `postponed:${d.dispatch_id}:${d.postponed_from}` }
}

/** 进程内定时器只是提醒机制：超过 24 小时的按 24 小时分段重布置，避免长定时器漂移；已过点立即。 */
export const SCHEDULE_SEGMENT_MS = 86_400_000
export function scheduleDelayOf(notBefore: number, now: number): number {
  return Math.min(Math.max(0, notBefore - now), SCHEDULE_SEGMENT_MS)
}
