/**
 * 并行组仲裁（F005 FR-008；design §5「仲裁」、DQ-005 / DQ-027，DOC-064 / 068）。
 *
 * 并行组 = 同一条用户消息产生的两个及以上派工（`group_id = source_message_id`），组内全部终态后才仲裁。
 * 取每个 settled 成员最后一条 accepted 建议，规范化为 (action, combo_ref, mode)，K = 非 done 的种类数：
 * 没有 settled 成员 → 不做任何事；K = 0 → 汇总提醒或整组一次情形 ④；K = 1 → 合并为一条推荐（落库前重新校验）；
 * K ≥ 2 → 交给协调者。展示顺序只用于呈现，**从不选定**。
 */

import type { WorkMode } from '@qiaozhi/orkest-contracts'

import { naturalNextOf } from './behavior-combo.ts'
import type { LandingSuggestion } from './handoff-landing.ts'
import { QUOTA_UNAVAILABLE_CODES, normalizeSuggestionArgs, validateSuggestion, type HandoffSuggestionArgs, type SuggestionFacts, type SuggestionRuleCode } from './handoff-rules.ts'

export interface ArbitrationMember {
  readonly dispatchId: string
  /** 组内先后（派工创建顺序），「组内最早派工」按它取。 */
  readonly order: number
  readonly state: 'settled' | 'failed' | 'cancelled'
  readonly comboRef: string
  /** 成员的显示名（拼进合并理由「另见 <成员>：…」）。 */
  readonly label: string
  readonly mode?: WorkMode
  readonly suggestions: readonly (LandingSuggestion & { readonly createdAt: number })[]
}

export interface ArbitrationInput {
  readonly groupId: string
  readonly members: readonly ArbitrationMember[]
  readonly facts: SuggestionFacts
  /** Room 路由偏好（prefer 在前、avoid 在后）。 */
  readonly routing?: { readonly prefer?: readonly string[]; readonly avoid?: readonly string[] }
}

export type ArbitrationDecision =
  | { readonly kind: 'skip' }
  | { readonly kind: 'summary'; readonly code: 'member_done_nothing_next' | 'member_done_no_suggestion' }
  | { readonly kind: 'quota_replan'; readonly subjectDispatchId: string }
  | { readonly kind: 'merge'; readonly parentDispatchId: string; readonly args: HandoffSuggestionArgs; readonly suggestionIds: readonly string[]; readonly notBefore?: number }
  | { readonly kind: 'conflict'; readonly subjectDispatchId: string; readonly suggestionIds: readonly string[] }

export interface Arbitration {
  /** 先落的事实：K = 1 合并重新校验不通过时，参与合并的建议改记 lapsed（DOC-064）。 */
  readonly lapses: readonly {
    readonly suggestionId: string
    readonly codes: readonly SuggestionRuleCode[]
    /** 与 codes 一一对应的人话原因（写进 lapsed 记录）。 */
    readonly reasons: readonly { readonly code: SuggestionRuleCode; readonly text: string }[]
  }[]
  readonly decision: ArbitrationDecision
}

type Picked = { readonly member: ArbitrationMember; readonly suggestion: LandingSuggestion & { readonly createdAt: number } }

export function arbitrate(input: ArbitrationInput): Arbitration {
  const settled = input.members.filter(m => m.state === 'settled')
  if (settled.length === 0) return { lapses: [], decision: { kind: 'skip' } }
  // 父派工 / subject 取组内最早的 **settled** 派工：失败的派工不是 F004 的「结果」候选，拿它作父派工会让协调者的
  // 验证推荐静默退回「最近一次」（实现期修订，design §5 同步）。
  const earliest = [...settled].sort((a, b) => a.order - b.order)[0] as ArbitrationMember

  const picked: Picked[] = []
  for (const member of settled) {
    const last = member.suggestions.filter(s => s.verdict === 'accepted').sort((a, b) => b.callSeq - a.callSeq)[0]
    // F033：合并键与合并结果用映射后的行为（plan / rework → 实现……），design §2「旧值映射」。
    if (last !== undefined) picked.push({ member, suggestion: { ...last, args: normalizeSuggestionArgs(last.args, input.facts.nextEdges).args } })
  }
  const active = picked.filter(p => p.suggestion.args.action !== 'done')
  const kinds = new Map<string, Picked[]>()
  for (const p of active) {
    const key = JSON.stringify([p.suggestion.args.action, p.suggestion.args.combo_ref, p.suggestion.args.mode])
    kinds.set(key, [...(kinds.get(key) ?? []), p])
  }

  if (kinds.size >= 2) {
    // 送出各 settled 成员最后一条 accepted 建议（design §5 触发表，F005-CODE-019）——「有人认为无需下一步」对协调者同样是信息；
    // done 排在非 done 之后由展示顺序本身保证（F005-CODE-026）。
    const ids = displayOrder(picked, input.routing).map(p => p.suggestion.id)
    return { lapses: [], decision: { kind: 'conflict', subjectDispatchId: earliest.dispatchId, suggestionIds: ids } }
  }

  let lapses: Arbitration['lapses'] = []
  if (kinds.size === 1) {
    const group = [...(kinds.values().next().value as Picked[])].sort((a, b) => a.suggestion.createdAt - b.suggestion.createdAt)
    const first = group[0] as Picked
    const others = group.slice(1).map(p => `另见 ${p.member.label}：${p.suggestion.args.instruction ?? p.suggestion.args.reason}`)
    const args: HandoffSuggestionArgs = { ...first.suggestion.args, reason: [first.suggestion.args.reason, ...others].join('；') }
    // 建议者 = 提出这条建议的成员（取合并组里最早的那条），不是组内最早的 settled 派工——suggest_downgrade 的档次比较对象（F005-CODE-004）。
    const verdict = validateSuggestion(args, { ...input.facts, suggesterComboRef: first.member.comboRef })
    if (verdict.ok) {
      return {
        lapses: [],
        decision: { kind: 'merge', parentDispatchId: earliest.dispatchId, args, suggestionIds: group.map(p => p.suggestion.id), ...(verdict.notBefore === undefined ? {} : { notBefore: verdict.notBefore }) },
      }
    }
    lapses = group.map(p => ({ suggestionId: p.suggestion.id, codes: verdict.reasons.map(r => r.code), reasons: verdict.reasons }))
  }

  // K = 0（或合并失败）：每个 settled 成员都「无合法建议、被拒 / 失效建议每条都带额度不可用码」→ 整组一次情形 ④。
  const lapsedIds = new Map(lapses.map(l => [l.suggestionId, l.codes]))
  const quotaOnly = settled.every(member => {
    const accepted = member.suggestions.some(s => s.verdict === 'accepted' && !lapsedIds.has(s.id))
    const failed = member.suggestions
      .map(s => (lapsedIds.has(s.id) ? { ...s, verdict: 'lapsed' as const, reasons: lapsedIds.get(s.id) ?? [] } : s))
      .filter(s => s.verdict === 'rejected' || s.verdict === 'lapsed')
    return !accepted && failed.length > 0 && failed.every(s => s.reasons.some(code => QUOTA_UNAVAILABLE_CODES.has(code)))
  })
  if (quotaOnly) return { lapses, decision: { kind: 'quota_replan', subjectDispatchId: earliest.dispatchId } }
  const allDone = lapses.length === 0 && settled.every(m => picked.some(p => p.member === m && p.suggestion.args.action === 'done'))
  return { lapses, decision: { kind: 'summary', code: allDone ? 'member_done_nothing_next' : 'member_done_no_suggestion' } }
}

function displayOrder(picked: readonly Picked[], routing: ArbitrationInput['routing']): Picked[] {
  return suggestionDisplayOrder(picked.map(p => ({ item: p, memberMode: p.member.mode, args: p.suggestion.args, createdAt: p.suggestion.createdAt })), routing)
}

/** 参与排序的一条建议：提出它的成员的模式、入参与提出时间。 */
export interface DisplayCandidate<T> {
  readonly item: T
  readonly memberMode?: WorkMode
  readonly args: HandoffSuggestionArgs
  readonly createdAt: number
}

/**
 * 展示顺序：非 done 在前、done 在后 → Room 偏好（prefer 前、avoid 后）→ 行为自然后继 → 提出时间。只排序、不选定。
 * 冲突仲裁与情形 ③（subject 属并行组）共用这一个函数（F005-CODE-018 / 026）。
 */
export function suggestionDisplayOrder<T>(items: readonly DisplayCandidate<T>[], routing?: ArbitrationInput['routing']): T[] {
  const preference = (ref: string | undefined): number =>
    ref !== undefined && (routing?.prefer ?? []).includes(ref) ? 0 : ref !== undefined && (routing?.avoid ?? []).includes(ref) ? 2 : 1
  // 模式的自然后继由「开发」的出边推出（实现 → 检视、检视 → 实现，F033 T038）；建议的行为先映射。
  const natural = (c: DisplayCandidate<T>): number => {
    const next = naturalNextOf(c.memberMode)
    return next !== undefined && next === normalizeSuggestionArgs(c.args).args.mode ? 0 : 1
  }
  const done = (c: DisplayCandidate<T>): number => (c.args.action === 'done' ? 1 : 0)
  return [...items].sort((a, b) =>
    done(a) - done(b)
    || preference(a.args.combo_ref) - preference(b.args.combo_ref)
    || natural(a) - natural(b)
    || a.createdAt - b.createdAt).map(c => c.item)
}
