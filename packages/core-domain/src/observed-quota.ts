/**
 * F014 T009（spec FR-008；design §5「失败重置时刻进入组合事实（观测窗口）」；ADR-0011 修订记录 2026-10-31）。
 *
 * 成员执行被额度拒绝时，CLI 报告的真实恢复时刻记在派工上（`failure_resets_at` / `failure_limit_scope`）。在该时刻之前，它作为一个
 * 「观测到已打满」的窗口叠加进组合事实——但只在实时额度说明不了情况时：实时不可读，或实时读数早于这次失败。实时读数更新时一律
 * 以实时为准（额度可能已提前恢复）。叠加后该组合视为可读，`quotaStatusOf` / `validateSuggestion` / `notBeforeTransition` 不改。
 *
 * 观测窗口以窗口名 {@link OBSERVED_WINDOW_LABEL} 标识（不给窗口加字段：协作元信息快照是内容寻址的，结构不变）。
 */
import type { RateLimitWindow } from '@qiaozhi/orkest-contracts'

import type { Dispatch } from './model.ts'

/** 观测窗口的窗口名（界面格式化为「观测:100%(<时刻>)」）。 */
export const OBSERVED_WINDOW_LABEL = '观测'

export interface ObservedLimit {
  readonly dispatchId: string
  readonly executorId: string
  readonly comboRef: string
  readonly resetsAt: number
  /** `account` = 整个账户的窗口（该执行器全部组合）；`combo` = 只关乎失败派工所用的组合。 */
  readonly scope: 'account' | 'combo'
  /** 失败结算的时刻（与实时读数的读取时刻比新旧）。 */
  readonly failedAt: number
}

/**
 * 还在生效的观测：额度失败、带重置时刻、时刻晚于 `now`。
 * @param dispatches - 全部派工（现算，不存储）。
 * @param now - 当前时刻（epoch ms）。
 */
export function observedLimitsOf(dispatches: readonly Dispatch[], now: number): readonly ObservedLimit[] {
  const out: ObservedLimit[] = []
  for (const d of dispatches) {
    if (d.state !== 'failed' || d.failure_code !== 'rate_limited' || d.failure_resets_at === undefined || d.failure_resets_at <= now) continue
    // 快照键是 `snapshotOf`（core-service/send.ts）写下的 snake_case。
    const executorId = d.combo_snapshot['executor_id']
    const comboRef = d.combo_snapshot['combo_ref']
    if (executorId === undefined || comboRef === undefined) continue
    out.push({
      dispatchId: d.dispatch_id, executorId, comboRef, resetsAt: d.failure_resets_at,
      scope: d.failure_limit_scope ?? 'combo', failedAt: Date.parse(d.settled_at ?? d.created_at),
    })
  }
  return out
}

/** 组合事实里与额度相关的部分。 */
export interface QuotaFact {
  readonly executorId: string
  readonly comboRef: string
  readonly rateLimits: boolean
  readonly windows?: readonly RateLimitWindow[]
}

/**
 * 按观测叠加一个组合的额度事实。
 * @param fact - 实时的组合额度事实。
 * @param liveReadAt - 实时额度窗口实际读到的时刻；`undefined` = 不知道（按「早于」处理）。
 * @param limits - {@link observedLimitsOf} 的结果。
 * @returns 叠加后的 `rateLimits` / `windows`；不适用时原样返回。
 */
export function overlayObservedQuota(fact: QuotaFact, liveReadAt: number | undefined, limits: readonly ObservedLimit[]): Pick<QuotaFact, 'rateLimits' | 'windows'> {
  const liveReadable = fact.rateLimits && (fact.windows ?? []).some(w => typeof w.usedPercent === 'number')
  const applicable = limits.filter(l =>
    l.executorId === fact.executorId
    && (l.scope === 'account' || l.comboRef === fact.comboRef)
    && (!liveReadable || liveReadAt === undefined || liveReadAt < l.failedAt))
  const unchanged = { rateLimits: fact.rateLimits, ...(fact.windows === undefined ? {} : { windows: fact.windows }) }
  if (applicable.length === 0) return unchanged
  const observed: RateLimitWindow = { label: OBSERVED_WINDOW_LABEL, usedPercent: 100, resetsAt: Math.max(...applicable.map(l => l.resetsAt)) }
  return { rateLimits: true, windows: [...(liveReadable ? fact.windows ?? [] : []), observed] }
}
