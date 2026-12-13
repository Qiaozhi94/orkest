/**
 * F009 T017 / T018 — 提醒行与排期行模型（spec FR-003 表；FR-005 协调入口；基线 §B13 / §B14）。
 *
 * F005 `ATTENTION_CODES` 全部 11 类逐类给出呈现位置（派工行 / 推荐卡 / 提醒行）、文案与动作。文案优先沿用 F005 派生时写好的
 * summary（它拥有文案）；排期类改写成「时刻」而不是 ISO 串；排期与到点文案不得暗示到点自动执行（F005 UX-003）。
 * 协调入口的 reason / about：未给建议 → no_suggestion（about = 父派工）；到点但额度读不出 → quota_replan（about = 该派工）；
 * 建议冲突 → user_asked；协调失败 → 沿用失败那次的 trigger（需要 about 却没有被协调对象时退回 user_asked——服务端会拒绝缺 about）。
 * @module @qiaozhi/orkest-core-ui/client/views/task/attention-rows
 */
import type { AttentionItem, ComboOption, CoordinatorCallView, Dispatch } from '@qiaozhi/orkest-core-service/types'

import { momentText } from '../../copy.ts'
import type { AskReason } from '../../data/api.ts'
import type { TaskAction } from './action-model.ts'
import { comboLabelOfRef } from './recommendation-model.ts'

/** 界面内动作（不经执行器）：聚焦唯一输入框去派工。 */
export type LocalAction = { readonly kind: 'compose' }
export type RowAction = TaskAction | LocalAction

export interface AttentionRow {
  readonly code: string
  readonly sourceKey: string
  readonly text: string
  readonly note?: string
  /** 呈现位置：F003 三类在派工行里（审批卡 / 状态未知 / 执行失败）、推荐在推荐卡、其余是独立的提醒行。 */
  readonly placement: 'dispatch' | 'card' | 'row'
  readonly dispatchId?: string
  readonly actions: readonly { readonly label: string; readonly action: RowAction }[]
  /** F033：弱提醒（讨论结束）——行首用中性图标、不计数、不参与需要介入。 */
  readonly weak?: boolean
  /** 成员或协调者明确表示无需下一步时，展示完成结论。 */
  readonly completion?: true
}

export interface RowContext {
  readonly dispatches: readonly Dispatch[]
  readonly coordinatorCalls: readonly CoordinatorCallView[]
  /** 组合清单：载体 combo_ref → 显示名（缺省只认得 dsh 原生，其余显示原始 ref）。F009-CODE-014。 */
  readonly combos?: readonly ComboOption[]
}

const COMPOSE = { label: '派工', action: { kind: 'compose' } as const }

function askFromCall(call: CoordinatorCallView | undefined, roomId: string): TaskAction {
  const about = call?.subject_dispatch_id
  const trigger = call?.trigger
  const reason: AskReason = trigger === 'no_suggestion' || trigger === 'quota_replan' ? (about === undefined ? 'user_asked' : trigger) : 'user_asked'
  return { kind: 'ask', roomId, reason, ...(about === undefined ? {} : { about }) }
}

export function attentionRowOf(item: AttentionItem, ctx: RowContext): AttentionRow {
  const base = { code: item.code, sourceKey: item.sourceKey }
  const dispatch = item.ref.kind === 'dispatch' ? ctx.dispatches.find(d => d.dispatch_id === item.ref.id) : undefined
  const call = item.ref.kind === 'coordinator_call' ? ctx.coordinatorCalls.find(c => c.id === item.ref.id) : undefined
  const onDispatch = item.ref.kind === 'dispatch' ? { dispatchId: item.ref.id } : {}
  switch (item.code) {
    case 'waiting_approval':
    case 'waiting_input':
    case 'unknown':
      return { ...base, ...onDispatch, text: item.summary, placement: 'dispatch', actions: [] }
    case 'failed':
      return { ...base, ...onDispatch, text: item.summary, placement: 'dispatch', actions: [COMPOSE] }
    case 'recommendation_pending':
      return { ...base, ...onDispatch, text: item.summary, placement: 'card', actions: [] }
    case 'schedule_due': {
      const unreadable = dispatch?.schedule_check?.result === 'unreadable'
      const id = item.ref.id
      return {
        ...base, ...onDispatch, placement: 'row', text: '额度已恢复，确认提交这条派工',
        ...(unreadable ? { text: '排期已到点，确认是否提交这条派工', note: '额度读不出，由你判断' } : {}),
        actions: [
          { label: '提交', action: { kind: 'confirm', dispatchId: id } },
          { label: '算了', action: { kind: 'cancel_schedule', dispatchId: id } },
          ...(unreadable ? [{ label: '请协调者重新规划', action: { kind: 'ask', roomId: item.roomId, reason: 'quota_replan', about: id } as const }] : []),
        ],
      }
    }
    case 'schedule_postponed':
      return {
        ...base, ...onDispatch, placement: 'row', text: `额度尚未恢复，已顺延到 ${dispatch?.not_before === undefined ? '新的重置时间' : momentText(dispatch.not_before)}`,
        actions: [{ label: '取消', action: { kind: 'cancel_schedule', dispatchId: item.ref.id } }],
      }
    case 'member_done_no_suggestion':
      return {
        ...base, ...onDispatch, placement: 'row', text: item.summary,
        actions: [COMPOSE, { label: '请协调者分析', action: { kind: 'ask', roomId: item.roomId, reason: 'no_suggestion', about: item.ref.id } }],
      }
    case 'member_done_nothing_next':
      return { ...base, ...onDispatch, placement: 'row', text: item.summary, actions: [], completion: true }
    // F033：讨论结束是弱提醒（中性行首、不计数）；检视没给结论是强提醒——两者都保留「派工」「请协调者分析」。
    case 'member_done_discussion':
    case 'verify_no_verdict':
      return {
        ...base, ...onDispatch, placement: 'row', text: item.summary, ...(item.weak === true ? { weak: true } : {}),
        actions: [COMPOSE, { label: '请协调者分析', action: { kind: 'ask', roomId: item.roomId, reason: 'no_suggestion', about: item.ref.id } }],
      }
    case 'coordinator_nothing_next':
      return { ...base, placement: 'row', text: `协调 · 由 ${call === undefined ? '协调者' : comboLabelOfRef(call.carrier_combo_ref, ctx.combos ?? [])} 分析：无需下一步`, actions: [], completion: true }
    case 'suggestions_conflict':
      return { ...base, placement: 'row', text: item.summary, actions: [{ label: '请协调者分析', action: { kind: 'ask', roomId: item.roomId, reason: 'user_asked', ...(call?.subject_dispatch_id === undefined ? {} : { about: call.subject_dispatch_id }) } }] }
    case 'coordinator_failed':
      return { ...base, placement: 'row', text: item.summary, actions: [{ label: '再请一次', action: askFromCall(call, item.roomId) }] }
    default:
      return { ...base, ...onDispatch, placement: 'row', text: item.summary, actions: [] }
  }
}

/** 尚未到点的排期（`proposed` + `not_before`，无提醒）：动作只有「取消」，动作区预留第二个按钮位（基线 §B13）。 */
export function scheduledRowOf(d: Dispatch): AttentionRow {
  const who = d.combo_snapshot.combo_label ?? '该组合'
  return {
    code: 'scheduled', sourceKey: `scheduled:${d.dispatch_id}`, placement: 'row', dispatchId: d.dispatch_id,
    text: `已排期 · 等 ${who} 额度 ${d.not_before === undefined ? '恢复' : momentText(d.not_before)} 恢复后提交`,
    actions: [{ label: '取消', action: { kind: 'cancel_schedule', dispatchId: d.dispatch_id } }],
  }
}
