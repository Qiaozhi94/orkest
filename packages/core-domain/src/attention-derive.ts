/**
 * 派生提醒（F005 T024；design §4「Event / Trace Contract」派生规则表，DOC-038 / 079）。
 *
 * 提醒**不是存储记录**：F003 的三类（等待审批 / 状态未知 / 执行失败）与本 Feature 的九类都从持久字段现算，
 * 所以重启前后一致、同一 `(对象, source_key)` 至多一条、不补发。只读快照，不读进程内状态。
 *
 * 共用判定 `advanced(scope, t)`：同一 Task（无 Task 时同一 Room）有 `submitted_at > t` 的派工，或 Task 不再 open，或 Room 已结束。
 * F011：范围与定位一律按有效任务（Room 现属任务，`effective-task.ts`），不读记录上的 `task_id` 快照（FR-013）。
 */

import { advancesScope, isEndedSummary, isSubjectCandidate } from './scope-advance.ts'
import { QUOTA_UNAVAILABLE_CODES, type SuggestionRuleCode } from './handoff-rules.ts'
import { systemPassTargetOf } from './behavior-combo.ts'
import { outcomeNeedsUser } from './combo-state.ts'
import type { EdgeOutcome } from './behavior-combo.ts'
import type { Dispatch, ExecutionRef } from './model.ts'
import { scheduleAttentionOf } from './not-before.ts'
import type { CoreSnapshot } from './projection.ts'
import { isRecommendationOrigin } from './f005-records.ts'
import { effectiveTaskOf, roomTaskIndexOf, scopeKeyOf } from './effective-task.ts'
import type { CoordinatorCall, HandoffSuggestion } from './f005-records.ts'

export const ATTENTION_CODES = [
  'waiting_approval', 'unknown', 'failed',
  'schedule_due', 'recommendation_pending', 'suggestions_conflict', 'coordinator_failed',
  'member_done_no_suggestion', 'member_done_nothing_next', 'coordinator_nothing_next', 'schedule_postponed',
  // F033 T038：只追加（派生值，不落盘）。讨论完成 → 弱提醒；检视结束没有结论 → 强提醒（design §2「检视结果」「弱提醒」）。
  'member_done_discussion', 'verify_no_verdict',
  // F008 UX-003：只追加。成员在等对提问的作答（与 waiting_approval 同档，定序紧随其后）。
  'waiting_input',
  // F016：只追加。执行节点还没有核对结果 / 执行结果的出边是「交给用户」（都由派工记录派生，design §3）。
  'execute_awaiting_check', 'verify_needs_user',
] as const
export type AttentionCode = (typeof ATTENTION_CODES)[number]

/**
 * 弱提醒：不计入 `attentionCount`、不参与「需要介入」与下一步、排在全部提醒之后（F033 `FR-014`）。
 * 由出边给出的提醒强度：讨论 → 结束（ADR-0013 决策 5「完成只出弱提醒，不标需要介入」）。
 */
export const WEAK_ATTENTION_CODES: ReadonlySet<AttentionCode> = new Set(['member_done_discussion'])

export function isStrongAttention(item: { readonly code: AttentionCode }): boolean {
  return !WEAK_ATTENTION_CODES.has(item.code)
}

export interface AttentionItem {
  readonly code: AttentionCode
  readonly sourceKey: string
  /** 事实时间（同类按它倒序）。 */
  readonly at: string
  readonly roomId: string
  readonly taskId?: string
  readonly ref: { readonly kind: 'dispatch' | 'coordinator_call'; readonly id: string }
  readonly summary: string
  /** F033：弱提醒（讨论结束）——不计数、不参与需要介入与下一步；UI 行首用中性图标。 */
  readonly weak?: true
}

/** 固定定序：枚举只追加，定序另列——verify_no_verdict 紧随 member_done_no_suggestion，弱提醒在最后。 */
const ORDER: readonly AttentionCode[] = [
  'waiting_approval', 'waiting_input', 'unknown', 'failed',
  'schedule_due', 'recommendation_pending', 'suggestions_conflict', 'coordinator_failed',
  'member_done_no_suggestion', 'verify_no_verdict', 'verify_needs_user', 'execute_awaiting_check', 'member_done_nothing_next', 'coordinator_nothing_next', 'schedule_postponed',
  'member_done_discussion',
]
const RANK: Readonly<Record<AttentionCode, number>> = Object.fromEntries(ORDER.map((c, i) => [c, i])) as Record<AttentionCode, number>
const TERMINAL: readonly Dispatch['state'][] = ['settled', 'failed', 'cancelled']

const isRecommendation = (d: Dispatch): boolean => isRecommendationOrigin(d.origin)
const labelOf = (d: Dispatch): string => d.combo_snapshot.combo_label ?? d.combo_snapshot.combo_ref ?? '成员'

interface Ctx {
  readonly s: CoreSnapshot
  readonly now: number
  readonly latestExec: ReadonlyMap<string, ExecutionRef>
  readonly suggestions: ReadonlyMap<string, readonly HandoffSuggestion[]>
  readonly calls: readonly CoordinatorCall[]
}

function ctxOf(s: CoreSnapshot, now: number): Ctx {
  const latestExec = new Map<string, ExecutionRef>()
  for (const e of s.executions) {
    const prev = latestExec.get(e.dispatch_id)
    if (prev === undefined || e.sequence > prev.sequence) latestExec.set(e.dispatch_id, e)
  }
  const suggestions = new Map<string, HandoffSuggestion[]>()
  for (const x of s.handoffSuggestions ?? []) suggestions.set(x.execution_id, [...(suggestions.get(x.execution_id) ?? []), x].sort((a, b) => a.call_seq - b.call_seq))
  return { s, now, latestExec, suggestions, calls: s.coordinatorCalls ?? [] }
}

/** design §4 `advanced(scope, t)`。 */
export function advanced(s: CoreSnapshot, where: { readonly room_id: string }, t: string): boolean {
  const rooms = roomTaskIndexOf(s.rooms)
  const scope = scopeKeyOf(where, rooms)
  if (s.dispatches.some(x => advancesScope(x) && (x.submitted_at ?? '') > t && scopeKeyOf(x, rooms) === scope)) return true
  return scopeNoLongerOpen(s, where)
}

/** 作用域不再打开：Task 不再 open（按有效任务），或 Room 已结束。重新打开 / 恢复后自然回到打开，提醒照常回来（派生，不存）。 */
function scopeNoLongerOpen(s: CoreSnapshot, where: { readonly room_id: string }): boolean {
  const rooms = roomTaskIndexOf(s.rooms)
  const taskId = effectiveTaskOf(where, rooms)
  const task = taskId === undefined ? undefined : s.tasks.find(x => x.task_id === taskId)
  if (task !== undefined && task.lifecycle !== 'open') return true
  return s.rooms.find(r => r.room_id === where.room_id)?.state === 'ended'
}

function suggestionsOf(c: Ctx, d: Dispatch): readonly HandoffSuggestion[] {
  const exec = c.latestExec.get(d.dispatch_id)
  return exec === undefined ? [] : c.suggestions.get(exec.execution_id) ?? []
}

function groupOf(s: CoreSnapshot, d: Dispatch): readonly Dispatch[] {
  if (d.source_message_id === undefined) return [d]
  const members = s.dispatches.filter(x => x.source_message_id === d.source_message_id)
  return members.length >= 2 ? members : [d]
}

/** 情形 ④ 的自动条件：没有 accepted 建议，且 rejected / lapsed 的每一条都带额度不可用码。 */
function quotaOnly(list: readonly HandoffSuggestion[]): boolean {
  if (list.some(x => x.verdict === 'accepted')) return false
  const failed = list.filter(x => x.verdict === 'rejected' || x.verdict === 'lapsed')
  return failed.length > 0 && failed.every(x => x.reasons.some(r => QUOTA_UNAVAILABLE_CODES.has(r.code as SuggestionRuleCode)))
}

/**
 * 只对 F005 起交付的派工派生 `member_done_*`：交付时一定写了 `host_tools_available`（不可用时是 `[]` + 原因）。
 * F003 / F004 时期的历史派工没有这个字段，那时还没有「下一步建议」，不回填提醒（与「历史派工不回填」同一原则）。
 */
function deliveredUnderF005(c: Ctx, d: Dispatch): boolean {
  return c.latestExec.get(d.dispatch_id)?.host_tools_available !== undefined
}

/** 父派工 / 组的「done」提醒被协调者接手（推荐或无需下一步）即消失。 */
function coordinated(c: Ctx, subject: string): boolean {
  return c.calls.some(x => x.subject_dispatch_id === subject && (x.outcome === 'recommended' || x.outcome === 'no_next_step'))
}

function unavailableNote(exec: ExecutionRef | undefined): string {
  if (exec?.host_tools_available?.includes('handoff') === true) return ''
  if (exec?.host_tools_unavailable_reason === 'session_predates') return '（此会话创建于 handoff 可用之前，成员无法给建议）'
  if (exec?.host_tools_unavailable_reason === 'cli_rejected') return '（本次执行 CLI 未接受 handoff）'
  if (exec?.host_tools_unavailable_reason === 'stub_unavailable') return '（本次执行未能挂上 handoff 工具）'
  return ''
}

function where(s: CoreSnapshot, d: { readonly room_id: string }): Pick<AttentionItem, 'roomId' | 'taskId'> {
  const taskId = effectiveTaskOf(d, s.rooms)
  return { roomId: d.room_id, ...(taskId === undefined ? {} : { taskId }) }
}

/**
 * 仍需介入的失败：failed 且用户没确认过（F033 `FR-018`）。任务列表状态与 F003 提醒共用这一个谓词，口径不漂移；
 * 已确认的失败按已结束计，派工的 failed 事实与失败码不变。
 */
export function isOpenFailure(d: Pick<Dispatch, 'state' | 'failure_acknowledged_at'>): boolean {
  return d.state === 'failed' && d.failure_acknowledged_at === undefined
}

/** F003 的三类：每个成员最近一次非 cancelled、非推荐（proposed）的派工（与任务列表状态同一选取口径）。 */
function f003Items(c: Ctx): AttentionItem[] {
  const latest = new Map<string, Dispatch>()
  for (const d of c.s.dispatches) {
    if (d.state === 'cancelled' || d.state === 'proposed' || isEndedSummary(d)) continue // F014-CODE-012 / 019：摘要失败只留 Room 里的「未换会话」行；在飞的要能看见等审批
    const prev = latest.get(d.target_participant_id)
    if (prev === undefined || d.created_at > prev.created_at || (d.created_at === prev.created_at && d.dispatch_id > prev.dispatch_id)) latest.set(d.target_participant_id, d)
  }
  const out: AttentionItem[] = []
  for (const d of latest.values()) {
    const observed = c.latestExec.get(d.dispatch_id)?.observed_state
    const item = (code: AttentionCode, summary: string): AttentionItem => ({ code, sourceKey: `${code}:${d.dispatch_id}`, at: d.created_at, ...where(c.s, d), ref: { kind: 'dispatch', id: d.dispatch_id }, summary })
    if (observed === 'waiting_approval') out.push(item('waiting_approval', `${labelOf(d)} 等待审批`))
    else if (observed === 'waiting_input') out.push(item('waiting_input', `${labelOf(d)} 在等你回答`))
    // BUG-20261031004：作用域不再打开时 failed / unknown 收起（其余提醒同一口径，事实仍在 Room 里）；上面两类不收：先停再关之后还在等，说明成员可能真在等。
    else if (scopeNoLongerOpen(c.s, d)) continue
    else if (d.state === 'submitted' && (observed === 'unknown' || observed === undefined)) out.push(item('unknown', `${labelOf(d)} 状态未知`))
    else if (isOpenFailure(d)) out.push(item('failed', `${labelOf(d)} 执行失败或中断`))
  }
  return out
}

function recommendationItems(c: Ctx): AttentionItem[] {
  const out: AttentionItem[] = []
  for (const d of c.s.dispatches) {
    if (d.state !== 'proposed' || !isRecommendation(d)) continue
    if (d.not_before === undefined) {
      out.push({ code: 'recommendation_pending', sourceKey: `rec:${d.dispatch_id}`, at: d.created_at, ...where(c.s, d), ref: { kind: 'dispatch', id: d.dispatch_id }, summary: `等待确认派工：${labelOf(d)}（${d.mode ?? 'implement'}）` })
      continue
    }
    const sched = scheduleAttentionOf(d, c.now)
    if (sched === undefined) continue
    const summary = sched.code === 'schedule_postponed'
      ? `额度仍不足，排期顺延到 ${d.not_before}`
      : d.schedule_check?.result === 'unreadable' ? '排期已到点：额度读不出，由你判断' : '排期已到点：额度已恢复，可以确认'
    out.push({ code: sched.code, sourceKey: sched.sourceKey, at: sched.code === 'schedule_due' ? d.schedule_check?.at ?? d.created_at : d.postponed_from ?? d.created_at, ...where(c.s, d), ref: { kind: 'dispatch', id: d.dispatch_id }, summary })
  }
  return out
}

/** 单独派工的 member_done_*（不属并行组）。 */
function doneItems(c: Ctx): AttentionItem[] {
  const out: AttentionItem[] = []
  for (const p of c.s.dispatches) {
    if (!isSubjectCandidate(p) || p.state !== 'settled' || p.settled_at === undefined || groupOf(c.s, p).length >= 2 || !deliveredUnderF005(c, p)) continue // F014：摘要派工不产「已完成」类提醒
    if (c.s.dispatches.some(x => x.parent_dispatch_id === p.dispatch_id && isRecommendation(x))) continue
    if (advanced(c.s, p, p.settled_at) || coordinated(c, p.dispatch_id)) continue
    const list = suggestionsOf(c, p)
    const last = list.filter(x => x.verdict === 'accepted').at(-1)
    const base = { sourceKey: `done:${p.dispatch_id}`, at: p.settled_at, ...where(c.s, p), ref: { kind: 'dispatch' as const, id: p.dispatch_id } }
    // F016：执行的结论只看 node_outcome——成员的 done 不代表「无需下一步」。
    if (p.mode === 'execute') {
      const item = executeItemOf(p, c.s.dispatches, base)
      if (item !== undefined) out.push(item)
      continue
    }
    // F033：讨论 → 结束只出弱提醒（done 或未给建议都是结束边）。
    const discussion = (): AttentionItem => ({ ...base, code: 'member_done_discussion', summary: `${labelOf(p)} 讨论已结束`, weak: true })
    if (last !== undefined && last.args.action === 'done') {
      // F016 T043：检视通过应沿系统出边落「执行」推荐；没落下（没有能取证的执行组合）→ 交给用户。
      if (p.mode === 'verify' && systemPassTargetOf(p.behavior_combo_def_version, p.behavior_node_id) !== undefined) {
        out.push({ ...base, code: 'verify_needs_user', summary: `${labelOf(p)} 检视通过，但没有能取证的执行组合，需要你决定下一步` })
        continue
      }
      out.push(p.mode === 'discuss' ? discussion() : { ...base, code: 'member_done_nothing_next', summary: `${labelOf(p)} 已完成，认为无需下一步` })
      continue
    }
    if (last !== undefined || quotaOnly(list)) continue // 有合法建议（推荐按理已落）或情形 ④（由 coordinator_* 呈现）
    if (p.mode === 'discuss') { out.push(discussion()); continue }
    const note = list.length === 0 ? unavailableNote(c.latestExec.get(p.dispatch_id)) : ''
    // BUG-20261017017：被停止的执行照实写「已停止」，不说成成员没给结论 / 已完成（提醒码不变，入口照旧）。
    const stopped = c.latestExec.get(p.dispatch_id)?.observed_state === 'stopped'
    // F033：检视结束而没有结论（verdictOf = undetermined）→ 强提醒，交用户决定。
    if (p.mode === 'verify') { out.push({ ...base, code: 'verify_no_verdict', summary: stopped ? `${labelOf(p)} 已停止，检视未完成` : `${labelOf(p)} 检视结束，未给结论${note}` }); continue }
    out.push({ ...base, code: 'member_done_no_suggestion', summary: stopped ? `${labelOf(p)} 已停止，等你决定下一步` : `${labelOf(p)} 已完成，等你决定下一步${note}` })
  }
  return out
}

const OUTCOME_TEXT: Readonly<Partial<Record<EdgeOutcome, string>>> = {
  impl_error: '实现错', test_error: '测试错', env_error: '环境错', design_defect: '设计缺陷', evidence_incomplete: '证据不完整',
}

/**
 * F016：执行派工的提醒——无结论待核对；结果出边为「交给用户」、或要落推荐而落不了（没有绑定实例 / 目标节点没有原作者——与
 * recordOutcome 同一判定 `outcomeLandingOf`，F016-CODE-019）、或推荐应落而记录不在（propose 被拒，F016-CODE-074，`outcomeNeedsUser`）
 * 时由用户决定下一步；其余（结束 / 推荐已落）不提醒。
 */
function executeItemOf(p: Dispatch, dispatches: readonly Dispatch[], base: Omit<AttentionItem, 'code' | 'summary'>): AttentionItem | undefined {
  const o = p.node_outcome?.outcome
  if (o === undefined) return { ...base, code: 'execute_awaiting_check', summary: `${labelOf(p)} 执行结束，结果待核对` }
  if (!outcomeNeedsUser(p, dispatches)) return undefined
  return { ...base, code: 'verify_needs_user', summary: `${labelOf(p)} 执行结果：${OUTCOME_TEXT[o] ?? o}，需要你决定下一步` }
}

/** 并行组的汇总（K = 0、未触发 ④）。 */
function groupItems(c: Ctx): AttentionItem[] {
  const out: AttentionItem[] = []
  const seen = new Set<string>()
  for (const d of c.s.dispatches) {
    const g = d.source_message_id
    if (g === undefined || seen.has(g)) continue
    const members = groupOf(c.s, d)
    if (members.length < 2) continue
    seen.add(g)
    const settled = members.filter(m => m.state === 'settled')
    if (!members.every(m => TERMINAL.includes(m.state)) || settled.length === 0 || !settled.every(m => deliveredUnderF005(c, m))) continue
    const lastSettled = settled.map(m => m.settled_at ?? '').sort().at(-1) ?? ''
    if (advanced(c.s, d, lastSettled)) continue
    const picks = settled.map(m => suggestionsOf(c, m).filter(x => x.verdict === 'accepted').at(-1))
    if (picks.some(x => x !== undefined && x.args.action !== 'done')) continue // K ≥ 1：合并推荐或冲突，另有呈现
    if (settled.every(m => quotaOnly(suggestionsOf(c, m)))) continue // 整组 ④
    const earliest = [...settled].sort((a, b) => a.created_at.localeCompare(b.created_at))[0] as Dispatch
    if (coordinated(c, earliest.dispatch_id)) continue
    const allDone = picks.every(x => x?.args.action === 'done')
    out.push({
      code: allDone ? 'member_done_nothing_next' : 'member_done_no_suggestion', sourceKey: `done:${g}`, at: lastSettled, ...where(c.s, earliest),
      ref: { kind: 'dispatch', id: earliest.dispatch_id }, summary: allDone ? '这组成员都已完成，认为无需下一步' : '这组成员都已完成，等你决定下一步',
    })
  }
  return out
}

function coordinatorItems(c: Ctx): AttentionItem[] {
  const out: AttentionItem[] = []
  for (const call of c.calls) {
    if (advanced(c.s, call, call.created_at)) continue
    const base = { at: call.created_at, ...where(c.s, call), ref: { kind: 'coordinator_call' as const, id: call.id } }
    if (call.outcome === 'no_next_step') { out.push({ ...base, code: 'coordinator_nothing_next', sourceKey: `coord:${call.id}`, summary: '协调者认为无需下一步' }); continue }
    if (call.outcome !== 'failed') continue
    const later = c.calls.some(x => x.room_id === call.room_id && x.created_at > call.created_at && (x.outcome === 'recommended' || x.outcome === 'no_next_step'))
    if (later) continue
    const reason = call.failure_reason === undefined ? '' : `（${call.failure_reason}）`
    out.push(call.trigger === 'conflict'
      ? { ...base, code: 'suggestions_conflict', sourceKey: `conflict:${call.group_id ?? call.id}`, summary: `成员建议互相冲突，协调者没能给出推荐${reason}` }
      : { ...base, code: 'coordinator_failed', sourceKey: `coord:${call.id}`, summary: `协调者没能给出推荐${reason}` })
  }
  return out
}

/** 全部派生提醒，按固定顺序：F003 三类（审批 > 未知 > 失败）→ 本 Feature 各类；同类按事实时间倒序。 */
/** 提醒的固定定序（design §4「投影合并」）：按提醒码的固定次序，同类按事实时间倒序，再按 sourceKey。F009 的「下一步」复用它。 */
export function compareAttention(a: AttentionItem, b: AttentionItem): number {
  return RANK[a.code] - RANK[b.code] || (a.at === b.at ? a.sourceKey.localeCompare(b.sourceKey) : a.at > b.at ? -1 : 1)
}

export function attentionItems(s: CoreSnapshot, now: number): AttentionItem[] {
  const c = ctxOf(s, now)
  const items = [...f003Items(c), ...recommendationItems(c), ...doneItems(c), ...groupItems(c), ...coordinatorItems(c)]
  return items.sort(compareAttention)
}

