/**
 * F033 T043（`FR-013`，D-004）—— 推荐即输入框草稿：草稿不另存，由 proposed 推荐现算（切任务后可恢复）。
 *
 * - 用户从建议条或推荐行点选一条已到点的 proposed 推荐填入草稿。
 * - 草稿 = @ 目标成员 + 行为 + 给下一成员的信息（推荐的 `instruction`）+ 一行来源说明；目标是检视时附警示。
 * - 带推荐关联发送 = 确认那条推荐（服务端一律走修改后确认，指令以输入框为准）；@ 被删光或换成多位成员时不再关联，按普通消息发出。
 * @module @qiaozhi/orkest-core-ui/client/draft-model
 */
import type { Dispatch, RoomView } from '@qiaozhi/orkest-core-service/types'

import { participantLabelOf, participantRoleOf, type WorkMode } from './dispatch-model.ts'
import type { Target } from './targets.ts'

/** BUG-20261012006：推荐草稿在输入框里时，推荐行与发送键说明「发送 = 接受」（F033 FR-013：行上只有「拒绝」）。 */
export const IN_DRAFT_HINT = '在输入框里 · 点「接受并发送」即接受'
export const ACCEPT_SEND = '接受并发送 ▸'
export const DRAFT_VERIFY_WARNING = '这段信息来自实现者，可能带入实现过程'
/** F016 T044：推荐的目标由 Core 按缺省目标规则选取（DOC-026）。 */
export const DRAFT_TARGET_DEFAULTED = '系统选了缺省组合，请核对'

export interface Draft {
  readonly recommendationId: string
  readonly target: Target
  readonly mode: WorkMode | undefined
  readonly body: string
  /** 来源说明（「来自成员 … 的建议」/「协调分析的建议」）。 */
  readonly note: string
  /** 目标是检视时的警示。 */
  readonly warning?: string
  /** F016 T044：随派工下发的 Finding 条数（实时读投影里 proposed 记录的 `finding_brief`；不进正文）。 */
  readonly findingCount?: number
  /** F016 T044：缺省目标的提示。 */
  readonly targetHint?: string
}

const isRecommendation = (d: Dispatch): boolean => d.origin !== 'user' // F016：四种推荐来源

/** 已到点、待确认的推荐，按创建时间先后（再按 id 稳定排序）。 */
export function pendingRecommendationsOf(view: Pick<RoomView, 'dispatches'>, now: number): readonly Dispatch[] {
  return view.dispatches
    .filter(d => isRecommendation(d) && d.state === 'proposed' && (d.not_before === undefined || Date.parse(d.not_before) <= now))
    .sort((a, b) => (a.created_at !== b.created_at ? (a.created_at < b.created_at ? -1 : 1) : a.dispatch_id < b.dispatch_id ? -1 : 1))
}

/** 推荐的目标成员：Room 里已有的活跃成员按成员 @；否则按组合 @（确认时由 Core 建默认成员）。 */
export function draftTargetOf(d: Dispatch, view: Pick<RoomView, 'participants' | 'dispatches'>): Target {
  const member = view.participants.find(p => p.participant_id === d.target_participant_id && p.kind === 'agent' && p.state === 'active')
  const comboRef = d.combo_snapshot.combo_ref ?? ''
  const label = d.combo_snapshot.combo_label ?? comboRef
  const executorId = d.combo_snapshot.executor_id
  return member !== undefined
    ? { key: `p:${member.participant_id}`, label: participantLabelOf(view, member.participant_id, label), role: participantRoleOf(view, member), executorId, comboRef: member.combo_ref, mention: { participantId: member.participant_id } }
    : { key: `c:${comboRef}`, label, executorId, comboRef, mention: { comboRef } }
}

function noteOf(d: Dispatch, view: Pick<RoomView, 'dispatches'>): string {
  if (d.origin === 'coordinator_recommended' || d.recommendation?.source === 'coordinator') return '草稿来自协调分析的建议'
  // F016：系统按「验证」组合出边推出 / 用户在验收视图（Evidence）发起。
  if (d.origin === 'system_recommended' || d.recommendation?.source === 'system') return '草稿来自系统推荐'
  if (d.origin === 'capability_recommended' || d.recommendation?.source === 'capability') return '草稿来自验收视图'
  const parent = d.parent_dispatch_id === undefined ? undefined : view.dispatches.find(p => p.dispatch_id === d.parent_dispatch_id)
  return `草稿来自成员 ${parent?.combo_snapshot.combo_label ?? '成员'} 的建议`
}

/** 当前该进草稿的推荐；没有返回 undefined。 */
export function draftOf(view: Pick<RoomView, 'dispatches' | 'participants'>, now: number, pick?: string): Draft | undefined {
  const pending = pendingRecommendationsOf(view, now)
  const d = pick === undefined ? pending[0] : pending.find(x => x.dispatch_id === pick)
  if (d === undefined) return undefined
  return {
    recommendationId: d.dispatch_id, target: draftTargetOf(d, view), mode: d.mode, body: d.instruction, note: noteOf(d, view),
    ...(d.mode === 'verify' ? { warning: DRAFT_VERIFY_WARNING } : {}),
    ...(d.finding_brief === undefined || d.finding_brief.ids.length === 0 ? {} : { findingCount: d.finding_brief.ids.length }),
    ...(d.target_defaulted === true ? { targetHint: DRAFT_TARGET_DEFAULTED } : {}),
  }
}

/**
 * 关联的推荐此刻是否仍待确认：被拒 / 过期 / 已确认后关联即失效（F033-CODE-010）——草稿换成另一条推荐而正文已改时，
 * `linked` 仍指着旧推荐，不在这里滤掉就会带着它发出、被服务端以 `not_proposed` 拒绝。
 * @param pendingIds - `pendingRecommendationsOf(view, now)` 的 id。
 */
export function liveLinkOf(linked: string | undefined, pendingIds: readonly string[]): string | undefined {
  return linked !== undefined && pendingIds.includes(linked) ? linked : undefined
}

/**
 * 发送时是否带推荐关联：草稿关联过、那条推荐仍待确认、且此刻恰好 @ 一位成员（被删光或换成多位 → 不关联，推荐照旧过期；
 * 推荐已失效 → 按普通消息发出，F033-CODE-010）。
 * @param pendingIds - `pendingRecommendationsOf(view, now)` 的 id。
 */
export function recommendationIdForSend(linked: string | undefined, pickedCount: number, pendingIds: readonly string[]): string | undefined {
  return pickedCount === 1 ? liveLinkOf(linked, pendingIds) : undefined
}
