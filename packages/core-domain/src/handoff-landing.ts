/**
 * 派工结算时怎么处理成员的建议（F005 FR-003 / FR-012；design §5「建议与落推荐」「目标成员解析」、DQ-011 / DQ-025）。
 *
 * 纯函数：输入是一次执行的建议记录与事实快照，输出是「要写的事实」+「结论」，由服务层执行。
 * 入参用本文件内的只读输入类型表达（DOC-063）：`HandoffSuggestion` 的存储形状在 T015 落地。
 */

import type { WorkMode } from '@qiaozhi/orkest-contracts'

import { memberPolicyOf } from './dispatch-rules.ts'
import { QUOTA_UNAVAILABLE_CODES, normalizeSuggestionArgs, validateSuggestion, type HandoffSuggestionArgs, type SuggestionFacts, type SuggestionRuleCode } from './handoff-rules.ts'
import { defaultMemberIdOf, numberedMemberIdOf, reviewerMemberIdOf } from './ids.ts'

/** 一次 `handoff` 调用的记录（落推荐只关心这几项）。 */
export interface LandingSuggestion {
  readonly id: string
  readonly callSeq: number
  readonly verdict: 'accepted' | 'rejected' | 'superseded' | 'lapsed'
  readonly args: HandoffSuggestionArgs
  /** rejected / lapsed 时的规则码。 */
  readonly reasons: readonly SuggestionRuleCode[]
}

export interface LandingInput {
  readonly dispatch: {
    readonly dispatchId: string
    readonly roomId: string
    readonly state: 'pending_start' | 'submitted' | 'settled' | 'failed' | 'cancelled' | 'proposed'
    /** 同一条用户消息产生了两个及以上派工（DQ-005）。 */
    readonly inParallelGroup: boolean
  }
  /** 该派工那次执行的全部建议记录。 */
  readonly suggestions: readonly LandingSuggestion[]
  /** 该执行的 `host_tools_available`；缺省 = 未知。 */
  readonly hostToolsAvailable?: readonly string[]
  readonly hostToolsUnavailableReason?: 'session_predates' | 'cli_rejected' | 'stub_unavailable'
  /** 结算这一刻的事实（重新校验用）。 */
  readonly facts: SuggestionFacts
}

export type LandingOutcome =
  | { readonly kind: 'none' }
  | { readonly kind: 'group' }
  | { readonly kind: 'nothing_next' }
  | { readonly kind: 'no_suggestion'; readonly unavailable?: 'session_predates' | 'cli_rejected' | 'stub_unavailable' }
  | { readonly kind: 'quota_replan' }
  | { readonly kind: 'propose'; readonly suggestionId: string; readonly args: HandoffSuggestionArgs; readonly notBefore?: number }

export interface Landing {
  /** 先落的事实：把这条 accepted 建议改记 lapsed（带规则码）。服务层必须在按结论行事之前写它（DOC-064）。 */
  readonly lapse?: {
    readonly suggestionId: string
    readonly codes: readonly SuggestionRuleCode[]
    /** 与 codes 一一对应的人话原因（写进 lapsed 记录的 reasons）。 */
    readonly reasons: readonly { readonly code: SuggestionRuleCode; readonly text: string }[]
  }
  readonly outcome: LandingOutcome
}

/** 结论：先取建议，后看可用性（可用性只决定「没有任何建议记录」时的文案，DQ-009）。 */
export function landRecommendation(input: LandingInput): Landing {
  if (input.dispatch.inParallelGroup) return { outcome: { kind: 'group' } }
  if (input.dispatch.state !== 'settled') return { outcome: { kind: 'none' } }

  const last = [...input.suggestions].filter(s => s.verdict === 'accepted').sort((a, b) => b.callSeq - a.callSeq)[0]
  let lapse: Landing['lapse']
  if (last !== undefined) {
    if (last.args.action === 'done') return { outcome: { kind: 'nothing_next' } }
    const verdict = validateSuggestion(last.args, input.facts)
    if (verdict.ok) {
      // F033：落下的推荐用映射后的行为（旧值 plan / rework / research 不再进新派工）。
      const args = normalizeSuggestionArgs(last.args, input.facts.nextEdges).args
      return { outcome: { kind: 'propose', suggestionId: last.id, args, ...(verdict.notBefore === undefined ? {} : { notBefore: verdict.notBefore }) } }
    }
    lapse = { suggestionId: last.id, codes: verdict.reasons.map(r => r.code), reasons: verdict.reasons }
  }

  // 没有合法建议：被拒 / 已失效的建议每一条都带额度不可用规则码 → 情形 ④。
  const failed = input.suggestions
    .map(s => (lapse !== undefined && s.id === lapse.suggestionId ? { ...s, verdict: 'lapsed' as const, reasons: lapse.codes } : s))
    .filter(s => s.verdict === 'rejected' || s.verdict === 'lapsed')
  const allQuota = failed.length > 0 && failed.every(s => s.reasons.some(code => QUOTA_UNAVAILABLE_CODES.has(code)))
  const outcome: LandingOutcome = allQuota
    ? { kind: 'quota_replan' }
    : input.suggestions.length === 0 && !(input.hostToolsAvailable ?? []).includes('handoff') && input.hostToolsUnavailableReason !== undefined
      ? { kind: 'no_suggestion', unavailable: input.hostToolsUnavailableReason }
      : { kind: 'no_suggestion' }
  return lapse === undefined ? { outcome } : { lapse, outcome }
}

/**
 * 推荐派工的目标成员（FR-012 / DQ-011 / F062）：与 F003/F062 身份规则同一函数，不自拼哈希。
 * 按 `memberPolicyOf(mode, track)`：冷启动行为（execute / research / 测试轨 verify）→ 编号成员；
 * 开发轨 verify → 专职检视成员；其余 → 默认成员。成员记录在确认时才建。
 */
export function resolveTarget(input: {
  readonly roomId: string
  readonly comboRef: string
  readonly mode: WorkMode
  readonly recommendationDispatchId: string
  readonly track?: 'impl' | 'test'
}): string {
  const policy = memberPolicyOf(input.mode, input.track)
  if (policy === 'fresh_numbered') return numberedMemberIdOf(input.roomId, input.comboRef, input.recommendationDispatchId)
  if (policy === 'reviewer') return reviewerMemberIdOf(input.roomId, input.comboRef)
  return defaultMemberIdOf(input.roomId, input.comboRef)
}
