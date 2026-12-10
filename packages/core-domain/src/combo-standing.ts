/**
 * F033 T052（FR-016 / D-023）—— 一个执行组合此刻的可用性结论（纯函数，校验共用）。
 *
 * 只有确定性结论才能用来拒绝：执行器离线（`unavailable`）、目录已验证且确实没有该组合（`missing`；深度只在该模型的深度表
 * 已读到时才算「确实没有」）。没拿到结论（目录未知 / 状态未知 / 深度表缺键）一律 `unknown`，不据以拒绝。
 * 事实不带三态字段（F033 之前的装配 / 测试替身）时按 `available` 推断，与旧口径一致。
 */

import { CLI_DEFAULT_MODEL, parseComboRef, type RateLimitWindow } from '@qiaozhi/orkest-contracts'

/** 组合可用性三态（与 core-service 的 `ComboAvailability` 同值）。 */
export type ComboAvailabilityValue = 'available' | 'unknown' | 'unavailable'

/** 校验事实里的一个组合（派工目标清单的一项）。 */
export interface SuggestionCombo {
  readonly comboRef: string
  /** 登录有效且执行器可用（F002 探测）；派生值 `availability === 'available'`。 */
  readonly available: boolean
  /** F033：可用性三态；缺省按 `available` 推断。 */
  readonly availability?: ComboAvailabilityValue
  /** F033：未知 / 不可用的原因（类别 + 原文）。 */
  readonly reason?: string
  /** F033：组合来自该执行器上次已验证的目录（本次目录未知），可选清单里标注「目录未刷新」。 */
  readonly catalogStale?: boolean
  /** `rate_limits` 能力位。 */
  readonly rateLimits: boolean
  readonly windows?: readonly RateLimitWindow[]
}

/** 求结论要读的事实（`SuggestionFacts` 的子集）。 */
export interface StandingFacts {
  readonly combos: readonly SuggestionCombo[]
  /** F033：本次目录不是已验证的执行器（目录未知 / 状态未知）→ 原因。不在清单里的组合按未知。 */
  readonly unknownExecutors?: ReadonlyMap<string, string>
  /** F033：确定性离线的执行器 → 原因。不在清单里的组合按不可用。 */
  readonly offlineExecutors?: ReadonlyMap<string, string>
  /** F033：目录（当前或沿用的）里深度表已读到的模型（按执行器）；缺省 = 不按深度区分（旧口径：不在清单即没有）。 */
  readonly effortsKnown?: ReadonlyMap<string, readonly string[]>
}

export type ComboStanding =
  | { readonly kind: 'available'; readonly combo: SuggestionCombo }
  | { readonly kind: 'unknown'; readonly combo?: SuggestionCombo; readonly reason: string }
  | { readonly kind: 'unavailable'; readonly combo?: SuggestionCombo; readonly reason: string }
  /** 目录已验证且确实没有。`reason` 只作补充说明（F008 D1 ④：组合模型是 CLI 当前默认、该模型没有所选深度），不改判别。 */
  | { readonly kind: 'missing'; readonly reason?: string }

/** 组合的可用性三态（缺省按 `available` 推断）。 */
export function availabilityOf(combo: SuggestionCombo): ComboAvailabilityValue {
  return combo.availability ?? (combo.available ? 'available' : 'unavailable')
}

/**
 * 一个组合此刻的结论。
 * @param comboRef - 待判的组合标识（可能是模型随手写的，不在清单里）。
 * @param facts - 派工目标清单与执行器级事实。
 */
export function comboStandingOf(comboRef: string, facts: StandingFacts): ComboStanding {
  const combo = facts.combos.find(c => c.comboRef === comboRef)
  if (combo !== undefined) {
    const availability = availabilityOf(combo)
    if (availability === 'available') return { kind: 'available', combo }
    if (availability === 'unknown') return { kind: 'unknown', combo, reason: combo.reason ?? '目录未刷新' }
    return { kind: 'unavailable', combo, reason: combo.reason ?? '登录失效或执行器不可用' }
  }
  const parsed = parseComboRef(comboRef)
  if (parsed === undefined) return { kind: 'missing' }
  const offline = facts.offlineExecutors?.get(parsed.executorId)
  if (offline !== undefined) return { kind: 'unavailable', reason: `执行器离线：${offline}` }
  const unknown = facts.unknownExecutors?.get(parsed.executorId)
  if (unknown !== undefined) return { kind: 'unknown', reason: unknown }
  if (parsed.effort !== undefined && facts.effortsKnown !== undefined) {
    const sameModel = facts.combos.some(c => {
      const p = parseComboRef(c.comboRef)
      return p !== undefined && p.executorId === parsed.executorId && p.configId === parsed.configId && p.model === parsed.model && availabilityOf(c) === 'available'
    })
    if (sameModel && !(facts.effortsKnown.get(parsed.executorId) ?? []).includes(parsed.model)) return { kind: 'unknown', reason: '该模型的深度表未读到' }
    // 组合模型是 CLI 当前默认（zcode）：用户换了默认模型后原来的深度可能没有了——确定性的 missing，原因写清（F008 D1 ④）。
    if (sameModel && parsed.model === CLI_DEFAULT_MODEL) return { kind: 'missing', reason: `当前默认模型没有深度 ${parsed.effort}` }
  }
  return { kind: 'missing' }
}

/** 可选清单（回给模型的文本）：可用的照列，未知的标注「目录未刷新」；不可用的不列。 */
export function selectableCombosText(combos: readonly SuggestionCombo[]): string {
  return combos.filter(c => availabilityOf(c) !== 'unavailable').map(c => (availabilityOf(c) === 'unknown' ? `${c.comboRef}（目录未刷新）` : c.comboRef)).join('、')
}

/** 「非不可用」的组合数（`verify_single_combo` 的口径：未知的也算可选）。 */
export function selectableCount(combos: readonly SuggestionCombo[]): number {
  return combos.filter(c => availabilityOf(c) !== 'unavailable').length
}
