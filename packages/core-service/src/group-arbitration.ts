/**
 * F005 T022 — 并行组汇合后的仲裁接线（design §5「仲裁」；FR-008，DQ-005 / DQ-027，DOC-064 / 068）。
 *
 * 挂在 `onTerminal` 上：成员结算时若它属并行组（同一条消息派出两个及以上派工），等组内**全部**终态后调一次 `arbitrate`（纯函数），按结论：
 * - skip（没有任何 settled 成员）→ 什么都不做，不调协调者；
 * - K = 1 合并 → 经 `propose` 落一条推荐（rule = arbitration_merge、父派工 = 组内最早的 settled 派工）；
 *   合并重新校验不通过 → **先**把参与合并的建议改记 lapsed，再按 K = 0 走；
 * - K = 0 → 汇总提醒是派生的（T024），不写；全体额度不可用 → 整组一次情形 ④（协调调用，触发键 `quota_replan:<group_id>`）；
 * - K ≥ 2 → 协调调用（trigger = conflict，触发键 `conflict:<group_id>`，送出按展示顺序排好的建议）。
 *
 * 重跑安全：合并推荐 id 由 `group:<group_id>` 确定性派生，协调调用 id 由触发键派生；同组的多次通知串行处理。
 */
import { PROBE_DERIVED_CODES, arbitrate, recommendationDispatchIdOf } from '@qiaozhi/orkest-core-domain'
import type { ArbitrationMember, CoordinatorCall, Dispatch, HandoffSuggestionArgs, SuggestionRuleCode } from '@qiaozhi/orkest-core-domain'

import type { CallRequest } from './coordinator-call.ts'
import { groupOf } from './coordinator-ask.ts'
import { judgeWithRecheck, readerOf } from './availability-check.ts'
import type { ReadComboFacts } from './availability-check.ts'
import type { CoreDeps } from './deps.ts'
import type { ComboFact, Rejection } from './dispatch-types.ts'
import { memberSuggestionFactsOf } from './handoff-intake.ts'
import { latestExecutionOf } from './queries.ts'
import type { ProposeInput } from './recommendation.ts'

export interface GroupArbitrationDeps extends CoreDeps {
  readonly comboFacts: () => Promise<readonly ComboFact[]>
  /** F033 FR-016：三态读取（未知不记失效、记失效前重探）；缺省退回已验证口径的 `comboFacts`。 */
  readonly readComboFacts?: ReadComboFacts
  readonly propose: (input: ProposeInput) => Promise<Dispatch | Rejection>
  readonly runSystemCall: (request: CallRequest) => Promise<CoordinatorCall | undefined>
  readonly onProposed?: (recommendation: Dispatch) => void
  /** 等某次执行上在途的 handoff 受理处理完（旁路调用要先探测额度才落建议，F005-CODE-023）。 */
  readonly waitIntake?: (executionId: string) => Promise<void>
}

const TERMINAL: readonly Dispatch['state'][] = ['settled', 'failed', 'cancelled']

export type GroupOutcome = ReturnType<typeof arbitrate>['decision'] | { readonly kind: 'waiting' } | { readonly kind: 'not_group' }

export class GroupArbitration {
  readonly #deps: GroupArbitrationDeps
  readonly #chains = new Map<string, Promise<GroupOutcome>>()

  constructor(deps: GroupArbitrationDeps) {
    this.#deps = deps
  }

  /** 成员终态时调用（按 group_id 串行）。 */
  onMemberTerminal(d: Dispatch): Promise<GroupOutcome> {
    const members = groupOf(this.#deps, d)
    const groupId = d.source_message_id
    if (members.length < 2 || groupId === undefined) return Promise.resolve({ kind: 'not_group' })
    const prev = this.#chains.get(groupId) ?? Promise.resolve<GroupOutcome>({ kind: 'waiting' })
    const next = prev.catch(() => ({ kind: 'waiting' }) as GroupOutcome).then(() => this.#arbitrate(groupId))
    this.#chains.set(groupId, next)
    void next.catch(() => undefined).finally(() => { if (this.#chains.get(groupId) === next) this.#chains.delete(groupId) })
    return next
  }

  async #arbitrate(groupId: string): Promise<GroupOutcome> {
    const { store, now } = this.#deps
    // 组内先后：创建时刻，同一刻（同一条消息一次派出）按消息里 @ 的先后——按 id 排会让「组内最早」随哈希漂移。
    const mentions = store.get('messages', groupId)?.mentions ?? []
    const rank = (d: Dispatch): number => { const i = mentions.indexOf(d.target_participant_id); return i < 0 ? mentions.length : i }
    const members = store.list('dispatches').filter(x => x.source_message_id === groupId)
      .sort((a, b) => a.created_at.localeCompare(b.created_at) || rank(a) - rank(b) || a.dispatch_id.localeCompare(b.dispatch_id))
    if (!members.every(m => TERMINAL.includes(m.state))) return { kind: 'waiting' }
    const mergedId = recommendationDispatchIdOf('member_recommended', `group:${groupId}`)
    if (store.get('dispatches', mergedId) !== undefined) return { kind: 'waiting' }
    // 读建议之前等组内每个成员在途的受理：各成员的终态钩子互不等待，触发仲裁的这一个等过自己的，别的成员的旁路调用可能还在探测额度。
    for (const m of members) {
      const exec = latestExecutionOf(this.#deps, m.dispatch_id)
      if (exec !== undefined) await this.#deps.waitIntake?.(exec.execution_id)
    }
    const earliestSettled = members.find(m => m.state === 'settled')
    // F033 FR-016：遇未知不记失效；凭缓存结论将要以探测得出的码记失效时，先强制重探一次、以新结论为准。
    const { lapses, decision } = await judgeWithRecheck(readerOf(this.#deps), read => arbitrate({
      groupId, members: members.map((m, i) => this.#memberOf(m, i)),
      facts: memberSuggestionFactsOf(this.#deps, earliestSettled ?? members[0]!, read),
    }), r => r.lapses.some(l => l.reasons.some(x => PROBE_DERIVED_CODES.has(x.code))))
    for (const l of lapses) {
      const s = store.get('handoff_suggestions', l.suggestionId)
      if (s?.verdict === 'accepted') await store.put('handoff_suggestions', { ...s, verdict: 'lapsed', reasons: [...l.reasons], lapsed_at: now() })
    }
    const roomId = members[0]!.room_id
    if (decision.kind === 'merge') {
      const args = decision.args
      if (args.action !== 'done' && args.combo_ref !== undefined && args.mode !== undefined) {
        const proposed = await this.#deps.propose({
          roomId, origin: 'member_recommended', sourceId: `group:${groupId}`, parentDispatchId: decision.parentDispatchId, comboRef: args.combo_ref, mode: args.mode,
          instruction: args.instruction ?? `（成员建议）${args.reason}`,
          recommendation: { source: 'member', suggestion_id: decision.suggestionIds[0]!, action: args.action, rule: 'arbitration_merge', reason: args.reason },
          ...(decision.notBefore === undefined ? {} : { notBefore: decision.notBefore }),
        })
        if (!('ok' in proposed)) this.#deps.onProposed?.(proposed)
      }
    }
    if (decision.kind === 'conflict') {
      await this.#deps.runSystemCall({
        roomId, trigger: 'conflict', initiatedBy: 'system', triggerKey: `conflict:${groupId}`, groupId, subjectDispatchId: decision.subjectDispatchId, suggestionIds: decision.suggestionIds,
      })
    }
    if (decision.kind === 'quota_replan') {
      const failed = members.flatMap(m => this.#suggestionsOf(m)).filter(s => s.verdict === 'rejected' || s.verdict === 'lapsed').map(s => s.id)
      await this.#deps.runSystemCall({
        roomId, trigger: 'quota_replan', initiatedBy: 'system', triggerKey: `quota_replan:${groupId}`, groupId, subjectDispatchId: decision.subjectDispatchId, suggestionIds: failed,
      })
    }
    return decision
  }

  #suggestionsOf(d: Dispatch) {
    const exec = latestExecutionOf(this.#deps, d.dispatch_id)
    return exec === undefined ? [] : this.#deps.store.list('handoff_suggestions').filter(s => s.execution_id === exec.execution_id)
  }

  #memberOf(d: Dispatch, order: number): ArbitrationMember {
    return {
      dispatchId: d.dispatch_id, order, state: d.state as ArbitrationMember['state'], comboRef: d.combo_snapshot.combo_ref ?? '',
      label: d.combo_snapshot.combo_label ?? d.dispatch_id, ...(d.mode === undefined ? {} : { mode: d.mode }),
      suggestions: this.#suggestionsOf(d).map(s => ({
        id: s.id, callSeq: s.call_seq, verdict: s.verdict, args: s.args as unknown as HandoffSuggestionArgs,
        reasons: s.reasons.map(r => r.code as SuggestionRuleCode), createdAt: Date.parse(s.created_at),
      })),
    }
  }
}
