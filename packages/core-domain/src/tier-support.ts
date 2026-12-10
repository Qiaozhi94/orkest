/**
 * F052 FR-011 —— 执行器不支持的审批档（执行器描述 `unsupported_tiers` / `unsupported_tier_reasons`）的判定与文案（纯函数）。
 *
 * - **原因文案由执行器给**（与 `tier_exceptions` 同一取法：执行器写、Core 与界面原样展示）；执行器没写某档的原因时用 Core 通用文案
 *   {@link TIER_UNSUPPORTED_FALLBACK}。dsh 原生在 0.2.2 下给的是「严格档依赖的 hook 插件已被 dsh 挪进 experimental」。
 * - 拒绝文案（入口拒绝的 message、交付前段的 `failure_detail`）= `<执行器名>不支持<档名>：<原因>`；组合选择的置灰副行 =
 *   `<档名>不可用：<原因>`（组标题已有执行器名）。
 * - **组合可选性**：{@link withTierAvailability} 把作用域档位不受支持的组合判为 `unavailable` 并带原因（已不可用的不改），
 *   协调调用的候选清单与界面置灰都按它，结论与入口拒绝是同一个判定（{@link tierUnsupportedReasonOf}）。
 * 只有执行器描述带了字段才会判为不支持：缺省 = 三档都支持，不推断。
 */
import type { ApprovalTier, ExecutorDescriptor } from '@qiaozhi/orkest-contracts'

/** 组合 / 执行器上的档位支持事实（组合事实与选项里用驼峰字段，取自执行器描述）。 */
export interface TierSupport {
  readonly unsupportedTiers?: readonly ApprovalTier[]
  readonly unsupportedTierReasons?: Readonly<Partial<Record<ApprovalTier, string>>>
}

/** 档名（拒绝与置灰文案用）。 */
export const TIER_NAMES: Readonly<Record<ApprovalTier, string>> = Object.freeze({ strict: '严格档', standard: '标准档', auto: '自动档' })

/** 执行器声明了不支持、却没写原因时的通用文案。 */
export const TIER_UNSUPPORTED_FALLBACK = '该执行器没有这一档所需的审批机制'

/** 执行器描述 → 档位支持事实（描述没写即空对象）。 */
export function tierSupportOf(descriptor: Pick<ExecutorDescriptor, 'unsupported_tiers' | 'unsupported_tier_reasons'> | undefined): TierSupport {
  const tiers = descriptor?.unsupported_tiers
  if (tiers === undefined || tiers.length === 0) return {}
  return { unsupportedTiers: [...tiers], ...(descriptor?.unsupported_tier_reasons === undefined ? {} : { unsupportedTierReasons: { ...descriptor.unsupported_tier_reasons } }) }
}

/** 该档不受支持时的原因（执行器给的，没有则通用文案）；受支持 → undefined。 */
export function tierUnsupportedReasonOf(support: TierSupport | undefined, tier: ApprovalTier): string | undefined {
  if (support?.unsupportedTiers?.includes(tier) !== true) return undefined
  const given = support.unsupportedTierReasons?.[tier]?.trim()
  return given === undefined || given === '' ? TIER_UNSUPPORTED_FALLBACK : given
}

/** 入口拒绝与交付前段失败的文案：`<执行器名>不支持<档名>：<原因>`。 */
export function tierUnsupportedMessageOf(executorName: string, tier: ApprovalTier, reason: string): string {
  return `${executorName}不支持${TIER_NAMES[tier]}：${reason}`
}

/** 组合选择置灰的副行：`<档名>不可用：<原因>`。 */
export function tierUnsupportedNoteOf(tier: ApprovalTier, reason: string): string {
  return `${TIER_NAMES[tier]}不可用：${reason}`
}

/** 可判可用性的组合（组合事实 / 建议事实的公共子集）。 */
export interface TierGatedCombo extends TierSupport {
  readonly available: boolean
  readonly availability?: 'available' | 'unknown' | 'unavailable'
  readonly reason?: string
}

/**
 * 组合可选性（F052 FR-011）：作用域档位不受支持的组合判为不可用并带原因（`<档名>不可用：<原因>`）；其余原样。
 * @param combos - 组合事实。
 * @param tier - 作用域当前审批档。
 */
export function withTierAvailability<T extends TierGatedCombo>(combos: readonly T[], tier: ApprovalTier): T[] {
  return combos.map(c => {
    const reason = tierUnsupportedReasonOf(c, tier)
    if (reason === undefined || c.availability === 'unavailable') return c
    return { ...c, available: false, availability: 'unavailable', reason: tierUnsupportedNoteOf(tier, reason) }
  })
}
