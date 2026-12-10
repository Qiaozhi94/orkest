/**
 * F009 T016 — 推荐卡模型（spec FR-002 / UX-003；基线 §B11 / §B12；F005 UX-001 / UX-002）。F033 T043 起渲染为推荐行（`recommendation-row.tsx`），
 * 待确认推荐的确认改由输入框草稿发出（FR-013）。
 *
 * 两种形态：成员建议（卡头取父派工的组合）/ 协调分析（「协调 · 由 <该次调用的载体> 分析」，不出现协调者的成员形象）。
 * 依据区显示推荐记录里的候选与排除原因（spec §6「与基线的已知差异」）。排期中的推荐（`proposed` + `not_before`）交给排期行。
 * @module @qiaozhi/orkest-core-ui/client/views/task/recommendation-model
 */
import { DSH_NATIVE_EXECUTOR_ID, nativeRouteOf } from '@qiaozhi/orkest-contracts'
import type { ComboOption, CoordinatorCallView, Dispatch, ExecutorStatus } from '@qiaozhi/orkest-core-service/types'

import { quotaOf } from '../../copy.ts'
import { modeLabelOf } from '../../dispatch-model.ts'
import type { TaskAction } from './action-model.ts'

export type CardState = 'pending' | 'scheduled' | 'accepted_as_is' | 'accepted_modified' | 'rejected' | 'expired'

export interface RecommendationCard {
  readonly dispatchId: string
  readonly form: 'member' | 'coordinator' | 'system' | 'capability'
  readonly header: string
  readonly target: string
  readonly mode: string
  readonly reason: string
  readonly candidates: readonly string[]
  readonly excluded: readonly { readonly combo: string; readonly reason: string }[]
  readonly state: CardState
  readonly outcomeText?: string
  readonly muted: boolean
  readonly carrierComboRef?: string
  readonly actions: readonly { readonly label: string; readonly action: TaskAction }[]
}

const OUTCOME_TEXT: Readonly<Record<string, string>> = {
  accepted_as_is: '已原样确认', accepted_modified: '已修改后确认', rejected: '已拒绝', expired: '已过期（任务状态已变）',
}

/** 组合 ref 的可读名：优先取可 @ 清单里的显示名；dsh 原生路由写成「dsh 原生 · <provider> · <模型> [· <深度>]」（F041 UX-003，与派工菜单同形）；认不出的原样显示。 */
export function comboLabelOfRef(ref: string, combos: readonly ComboOption[]): string {
  const known = combos.find(c => c.comboRef === ref)
  if (known !== undefined) return known.comboLabel
  // F041 DQ-006：新形态（model 段 = provider/model）与 F005 旧形态（configId = provider）都按路由读出模型。
  const route = nativeRouteOf(ref)
  if (route !== undefined) return ['dsh', route.provider, route.model, ...(route.effort === undefined || route.effort.length === 0 ? [] : [route.effort])].join(' · ')
  const [executor, , model] = ref.split('/').map(s => { try { return decodeURIComponent(s) } catch { return s } })
  if (executor === DSH_NATIVE_EXECUTOR_ID) return `dsh · ${model ?? ''}`.trim()
  return ref
}

/** F014 T024（FR-006）：依据区的候选带该组合的额度（`quotaOf` 同一格式）；执行器读不到时只有名字。 */
function candidateBasisOf(ref: string, combos: readonly ComboOption[], executors: readonly ExecutorStatus[] | undefined): string {
  const label = comboLabelOfRef(ref, combos)
  const executorId = combos.find(c => c.comboRef === ref)?.executorId
  const executor = executorId === undefined ? undefined : executors?.find(e => e.executorId === executorId)
  return executor === undefined ? label : `${label}（额度 ${quotaOf(executor).text}）`
}

export function isRecommendation(d: Dispatch): boolean {
  return d.origin !== 'user' // F016：四种推荐来源
}

export function recommendationCardOf(d: Dispatch, view: { readonly dispatches: readonly Dispatch[]; readonly coordinatorCalls: readonly CoordinatorCallView[] }, combos: readonly ComboOption[], executors?: readonly ExecutorStatus[]): RecommendationCard {
  const detail = d.recommendation
  const form: RecommendationCard['form'] = d.origin === 'coordinator_recommended' || detail?.source === 'coordinator' ? 'coordinator'
    : d.origin === 'system_recommended' || detail?.source === 'system' ? 'system'
    : d.origin === 'capability_recommended' || detail?.source === 'capability' ? 'capability' : 'member'
  const call = detail?.coordinator_call_id === undefined ? undefined : view.coordinatorCalls.find(c => c.id === detail.coordinator_call_id)
  const parent = d.parent_dispatch_id === undefined ? undefined : view.dispatches.find(p => p.dispatch_id === d.parent_dispatch_id)
  const parentLabel = parent?.combo_snapshot.combo_label ?? '成员'
  const header = form === 'coordinator'
    ? `协调 · 由 ${call === undefined ? '协调者' : comboLabelOfRef(call.carrier_combo_ref, combos)} 分析`
    : form === 'system' ? '系统推荐'
    : form === 'capability' ? '验收视图发起'
    : `来自成员 ${parentLabel} 的建议`
  const outcome = d.recommendation_outcome
  const state: CardState = outcome !== undefined ? outcome : d.state === 'proposed' && d.not_before !== undefined ? 'scheduled' : 'pending'
  // F033 FR-013：推荐不再有卡上的「原样确认 / 修改后确认」——草稿进输入框，发出即确认；行上只留「拒绝」
  //（「放进输入框」是本地动作，由推荐行组件加）。
  const actions = state === 'pending' && d.state === 'proposed'
    ? [{ label: '拒绝', action: { kind: 'reject', dispatchId: d.dispatch_id } as const }]
    : []
  return {
    dispatchId: d.dispatch_id,
    form,
    header,
    target: d.combo_snapshot.combo_label ?? (d.combo_snapshot.combo_ref === undefined ? '' : comboLabelOfRef(d.combo_snapshot.combo_ref, combos)),
    mode: modeLabelOf(d.mode),
    reason: detail?.reason ?? '',
    candidates: (detail?.candidates ?? []).map(ref => candidateBasisOf(ref, combos, executors)),
    excluded: (detail?.excluded ?? []).map(e => ({ combo: comboLabelOfRef(e.combo_ref, combos), reason: e.reason })),
    state,
    ...(outcome === undefined ? {} : { outcomeText: OUTCOME_TEXT[outcome] ?? outcome }),
    muted: outcome === 'expired' || outcome === 'rejected',
    ...(call === undefined ? {} : { carrierComboRef: call.carrier_combo_ref }),
    actions,
  }
}
