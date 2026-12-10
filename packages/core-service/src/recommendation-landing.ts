/**
 * F005 T018 — 派工终态时处理成员的建议（design §5「建议与落推荐」；FR-003 / FR-012 / NFR-001，DOC-064）。
 *
 * 挂在 `DispatchService.onTerminal` 上：读该派工最新一次执行的建议记录与此刻的事实 → `landRecommendation`（纯函数）→ 执行结论：
 * - 结束时重新校验不通过 → **先**把那条 accepted 改记 lapsed（带规则码与 lapsed_at），再往下走——否则存储里它仍是 accepted，
 *   「未给建议」的派生依据不成立、推荐也不落，用户什么都看不到；重启后的补发扫描也不会按届时的额度把它重新判活；
 * - 通过 → 经 `propose` 落 proposed 推荐派工（确定性 id），并在建议上记 `proposed_dispatch_id`；
 * - 情形 ④（被拒 / 失效的建议每一条都带额度不可用码）→ 交给协调者（`onQuotaReplan`，T021 接上）；
 * - `done` / 无建议 / 未结算 / 并行组 → 不写任何东西（提醒是派生的，T024；并行组由 T022 汇合后仲裁）。
 *
 * 除情形 ④ 外不调用任何模型（NFR-001）。重跑安全：已落过推荐的建议直接跳过，不按届时的事实重新校验。
 * `HandoffSuggestion` 的写 owner 是 orkestCoordinator 一侧（本模块）；`Dispatch` 只经 `propose` 写。
 */
import {
  PROBE_DERIVED_CODES, canonicalBehaviorOf, comboDefOfVersion, edgeModesOf, landRecommendation, recommendationDispatchIdOf, subjectOf,
  isSubjectCandidate,
} from '@qiaozhi/orkest-core-domain'
import type {
  Dispatch, HandoffSuggestion, HandoffSuggestionArgs, LandingOutcome, LandingSuggestion, SuggestionRuleCode,
} from '@qiaozhi/orkest-core-domain'

import { judgeWithRecheck, readerOf } from './availability-check.ts'
import type { ReadComboFacts } from './availability-check.ts'
import type { CoreDeps } from './deps.ts'
import type { ComboFact, Rejection } from './dispatch-types.ts'
import { memberSuggestionFactsOf } from './handoff-intake.ts'
import type { ProposeInput } from './recommendation.ts'
import { latestExecutionOf } from './queries.ts'
import { landSystemPass } from './system-edge-landing.ts'

export interface LandingDeps extends CoreDeps {
  readonly comboFacts: () => Promise<readonly ComboFact[]>
  /** F033 FR-016：三态读取（未知不记失效、记失效前重探）；缺省退回已验证口径的 `comboFacts`。 */
  readonly readComboFacts?: ReadComboFacts
  /** 情形 ④：交给协调者（trigger = quota_replan, initiated_by = system）。缺省不处理（T021 接上）。 */
  readonly onQuotaReplan?: (dispatch: Dispatch) => Promise<void>
  /**
   * 等该执行在途的 handoff 受理处理完（F005-CODE-008）：旁路（observed）调用在 tool_result 时就进来了，受理还在等额度探测时
   * 派工可能已经结算——不等就读到「无建议」，推荐不落、提醒也不出，只能等重启补发。
   */
  readonly waitIntake?: (executionId: string) => Promise<void>
  /** 落下一条推荐之后（排期推荐由此布置 not_before 定时器，T020）。 */
  readonly onProposed?: (recommendation: Dispatch) => void
}

export interface LandingTarget {
  propose(input: ProposeInput): Promise<Dispatch | Rejection>
  onTerminal(listener: (d: Dispatch) => void | Promise<void>): () => void
}

export class RecommendationLanding {
  readonly #deps: LandingDeps
  readonly #dispatch: LandingTarget

  constructor(deps: LandingDeps, dispatch: LandingTarget) {
    this.#deps = deps
    this.#dispatch = dispatch
  }

  /** 注册到派工服务的终态钩子；返回退订函数。 */
  attach(): () => void {
    return this.#dispatch.onTerminal(async d => { await this.land(d) })
  }

  /** 处理一个终态派工；返回结论（`skipped` = 已落过推荐）。 */
  async land(d: Dispatch): Promise<LandingOutcome | { readonly kind: 'skipped' }> {
    if (!isSubjectCandidate(d)) return { kind: 'skipped' } // F014：摘要派工不触发协调、不落推荐
    const { store, now } = this.#deps
    const exec = latestExecutionOf(this.#deps, d.dispatch_id)
    if (exec !== undefined) await this.#deps.waitIntake?.(exec.execution_id)
    const records = exec === undefined ? [] : store.list('handoff_suggestions').filter(s => s.execution_id === exec.execution_id)
    const last = records.filter(s => s.verdict === 'accepted').sort((a, b) => b.call_seq - a.call_seq)[0]
    const landed = last === undefined ? undefined : store.get('dispatches', recommendationDispatchIdOf('member_recommended', last.id))
    if (last !== undefined && landed !== undefined) {
      // F033-CODE-016：推荐落下后、回写建议之前崩溃 → 补写 proposed_dispatch_id 与「回到实现」的改写留痕（由已落的推荐反推）。
      if (last.proposed_dispatch_id === undefined) {
        const suggested = typeof last.args.combo_ref === 'string' ? last.args.combo_ref : undefined
        const rewritten = suggested !== undefined && landed.combo_snapshot.combo_ref !== suggested ? { target_rewritten_from: suggested } : {}
        await store.put('handoff_suggestions', { ...last, proposed_dispatch_id: landed.dispatch_id, ...rewritten })
      }
      return { kind: 'skipped' }
    }
    // F033 FR-016：遇未知不记失效（校验放行）；凭缓存结论将要以探测得出的码记失效时，先强制重探一次、以新结论为准。
    const landing = await judgeWithRecheck(readerOf(this.#deps), read => landRecommendation({
      dispatch: { dispatchId: d.dispatch_id, roomId: d.room_id, state: d.state, inParallelGroup: this.#inParallelGroup(d) },
      suggestions: records.map(toLanding),
      ...(exec?.host_tools_available === undefined ? {} : { hostToolsAvailable: exec.host_tools_available }),
      ...(exec?.host_tools_unavailable_reason === undefined ? {} : { hostToolsUnavailableReason: exec.host_tools_unavailable_reason }),
      facts: memberSuggestionFactsOf(this.#deps, d, read),
    }), l => l.lapse?.codes.some(code => PROBE_DERIVED_CODES.has(code)) === true)
    if (landing.lapse !== undefined) {
      const s = store.get('handoff_suggestions', landing.lapse.suggestionId)
      if (s !== undefined) await store.put('handoff_suggestions', { ...s, verdict: 'lapsed', reasons: [...landing.lapse.reasons], lapsed_at: now() })
    }
    const outcome = landing.outcome
    if (outcome.kind === 'propose') await this.#propose(d, outcome)
    if (outcome.kind === 'quota_replan') await this.#deps.onQuotaReplan?.(d)
    // F016 T043：检视通过沿系统出边落「执行」推荐（成员的 done 不落成员推荐）。
    await landSystemPass({ comboFacts: this.#deps.comboFacts, propose: input => this.#dispatch.propose(input) }, d, records)
    return outcome
  }

  async #propose(d: Dispatch, outcome: Extract<LandingOutcome, { kind: 'propose' }>): Promise<void> {
    const { store } = this.#deps
    const args = outcome.args
    if (args.action === 'done' || args.combo_ref === undefined || args.mode === undefined) return
    const author = this.#returnToAuthor(d, args)
    const comboRef = author?.comboRef ?? args.combo_ref
    const proposed = await this.#dispatch.propose({
      roomId: d.room_id, origin: 'member_recommended', sourceId: outcome.suggestionId, parentDispatchId: d.dispatch_id,
      comboRef, mode: args.mode, instruction: args.instruction ?? `（成员建议）${args.reason}`,
      ...(author === undefined ? {} : { targetParticipantId: author.participantId }),
      recommendation: { source: 'member', suggestion_id: outcome.suggestionId, action: args.action, rule: 'member_handoff', reason: args.reason },
      ...(outcome.notBefore === undefined ? {} : { notBefore: outcome.notBefore }),
    })
    if ('ok' in proposed) {
      console.error(`[orkest] 派工 ${d.dispatch_id} 的推荐没有落下：${proposed.code} ${proposed.message}`)
      return
    }
    this.#deps.onProposed?.(proposed)
    const s = store.get('handoff_suggestions', outcome.suggestionId)
    const rewritten = author !== undefined && author.comboRef !== args.combo_ref ? { target_rewritten_from: args.combo_ref } : {}
    if (s !== undefined && s.proposed_dispatch_id === undefined) await store.put('handoff_suggestions', { ...s, proposed_dispatch_id: proposed.dispatch_id, ...rewritten })
  }

  /**
   * 回到原作者（`same_author_or_suggested` 出边，design §2「回到实现」、F016 design §5「验证」组合表）：父派工节点上通向建议行为的
   * 非系统出边是 `same_author_or_suggested` 时改写目标（续用其会话）——
   * - fail 边（检视建议交回实现，F033）：检视对象是一次派工 → 被检视派工的作者；对象是文件 → 不改写；
   * - 非 fail 边（「验证」的 `design --handoff--> impl`，F016-CODE-054）：父派工自己的作者（设计成员续写测试，不落建议组合的缺省成员——
   *   缺省流程里那就是开发实现者，续用其会话必 `track_violation`）。
   * 其余出边（`fresh` / `suggested`）不改写，按建议的组合走普通派工规则。
   */
  #returnToAuthor(d: Dispatch, args: HandoffSuggestionArgs): { readonly participantId: string; readonly comboRef: string } | undefined {
    if (args.action !== 'next_member') return undefined
    const def = comboDefOfVersion(d.behavior_combo_def_version)
    const behavior = canonicalBehaviorOf(args.mode)
    const edges = def === undefined || behavior === undefined ? []
      : def.edges.filter(e => e.from === d.behavior_node_id && e.system !== true && e.target === 'same_author_or_suggested' && edgeModesOf(def, e).some(m => canonicalBehaviorOf(m) === behavior))
    if (edges.length === 0) return undefined
    const authorOf = edges.some(e => e.outcome === 'fail') ? this.#subjectAuthor(d) : d
    if (authorOf === undefined) return undefined
    const participant = this.#deps.store.get('participants', authorOf.target_participant_id)
    const comboRef = participant?.combo_ref ?? authorOf.combo_snapshot.combo_ref
    return comboRef === undefined ? undefined : { participantId: authorOf.target_participant_id, comboRef }
  }

  /** 检视派工的对象派工（对象是文件 → undefined）。 */
  #subjectAuthor(d: Dispatch): Dispatch | undefined {
    const subjectId = subjectOf(d)
    return subjectId === undefined ? undefined : this.#deps.store.get('dispatches', subjectId)
  }

  /** 同一条用户消息产生了两个及以上派工（DQ-005）。 */
  #inParallelGroup(d: Dispatch): boolean {
    const source = d.source_message_id
    return source !== undefined && this.#deps.store.list('dispatches').filter(x => x.source_message_id === source).length >= 2
  }
}

/** 存储形状 → 纯函数入参。accepted 的入参已按 schema 校验过；其余只用来看规则码。 */
function toLanding(s: HandoffSuggestion): LandingSuggestion {
  return { id: s.id, callSeq: s.call_seq, verdict: s.verdict, args: s.args as unknown as HandoffSuggestionArgs, reasons: s.reasons.map(r => r.code as SuggestionRuleCode) }
}
