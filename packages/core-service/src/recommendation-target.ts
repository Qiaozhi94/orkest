/**
 * F062 — 推荐落盘与确认时的轨道解析与目标成员解析（从 `recommendation.ts` 拆出，守 350 行上限）。
 */
import {
  assignComboDirect, assignComboViaEdge, mapLegacyMode, memberPolicyOf, numberedMemberIdOf, resolveTarget,
} from '@qiaozhi/orkest-core-domain'
import type { ComboAssignment, Dispatch, WorkMode } from '@qiaozhi/orkest-core-domain'

import { comboStateFor } from './behavior-source.ts'
import type { DispatchDeps, Rejection } from './dispatch-types.ts'
import { reject } from './rejection.ts'
import { isReviewerParticipant } from './send-targets.ts'

/** 落推荐时推导目标轨道：预置归属优先，否则沿父派工出边推出（确保 F016 测试轨 `review` 走 `fresh_numbered`）。 */
export function proposedTrackOf(
  deps: Pick<DispatchDeps, 'store'>,
  input: { readonly behaviorCombo?: ComboAssignment; readonly parentDispatchId?: string; readonly mode: WorkMode },
  dispatchId: string,
): 'impl' | 'test' | undefined {
  if (input.behaviorCombo?.track !== undefined) return input.behaviorCombo.track
  if (input.parentDispatchId === undefined) return undefined
  const parent = deps.store.get('dispatches', input.parentDispatchId)
  return assignComboViaEdge(parent, { dispatchId, behavior: input.mode }, deps.store.list('dispatches'))?.track
}

/** 确认推荐时推导目标轨道：行为未改时沿用预置轨道或父派工出边；改了行为不沿测试轨。 */
export function confirmTrackOf(
  deps: Pick<DispatchDeps, 'store'>,
  d: Dispatch,
  mode: WorkMode,
  originalMode: WorkMode,
): 'impl' | 'test' | undefined {
  if (mode !== originalMode) return undefined
  if (d.track !== undefined) return d.track
  const parent = d.parent_dispatch_id === undefined ? undefined : deps.store.get('dispatches', d.parent_dispatch_id)
  return assignComboViaEdge(parent, { dispatchId: d.dispatch_id, behavior: mode }, deps.store.list('dispatches'))?.track
}

/**
 * 确认的目标成员：检视总按轨道解析，包括升级前仍待确认的推荐。其他行为在组合与行为都没改时沿用原目标。
 */
export function confirmTargetOf(
  d: Dispatch,
  comboRef: string,
  mode: WorkMode,
  originalMode: WorkMode,
  track?: 'impl' | 'test',
): string {
  if (mode !== 'verify' && comboRef === (d.combo_snapshot.combo_ref ?? '') && mode === originalMode) return d.target_participant_id
  const policy = memberPolicyOf(mode, track)
  // F016-CODE-009：推荐落在编号成员（新「验证」实例的首派）而草稿只换了组合 → 仍是新编号成员，不退回该组合的缺省成员。
  const numbered = mode === originalMode && policy === 'default' && d.target_participant_id === numberedMemberIdOf(d.room_id, d.combo_snapshot.combo_ref ?? '', d.dispatch_id)
  if (numbered) return numberedMemberIdOf(d.room_id, comboRef, d.dispatch_id)
  return resolveTarget({ roomId: d.room_id, comboRef, mode, ...(track === undefined ? {} : { track }), recommendationDispatchId: d.dispatch_id })
}

/** 确认预检与落盘使用同一个目标，并拒绝把普通派工发给专职检视成员。 */
export function confirmationTargetOf(
  deps: Pick<DispatchDeps, 'store'>, d: Dispatch, comboRef: string, mode: WorkMode, originalMode: WorkMode,
  track: 'impl' | 'test' | undefined, participantId: string | undefined,
): string | Rejection {
  const target = (memberPolicyOf(mode, track) === 'default' ? participantId : undefined) ?? confirmTargetOf(d, comboRef, mode, originalMode, track)
  if (mode !== 'verify' && [target, participantId].some(id => id !== undefined && isReviewerParticipant(deps, d.room_id, id, comboRef))) {
    return reject('invalid_input', '检视成员仅用于检视，请切换为常规成员或使用「检视」行为')
  }
  return target
}

/** 确认这条推荐时会定的实例归属（与 `confirmIntentOf` 同一个判定）：草稿预览据此按交付口径装配节点来源。 */
export function confirmComboOf(deps: DispatchDeps, d: Dispatch, mode: WorkMode, target: string): ComboAssignment | undefined {
  const originalMode = mapLegacyMode(d.mode ?? 'implement').mode ?? 'implement'
  return behaviorComboOf(deps, d, mode, mode !== originalMode, target)
}

/** F033 实例归属：原样或只改成员 / 组合 / 指令 → 沿推荐出边；改了行为、或父派工没有这样的出边 → 按用户直接派工规则归属。 */
export function behaviorComboOf(deps: DispatchDeps, d: Dispatch, mode: WorkMode, behaviorChanged: boolean, target: string): ComboAssignment | undefined {
  const preset = presetComboOf(d)
  if (!behaviorChanged && preset !== undefined) return preset
  const parent = d.parent_dispatch_id === undefined ? undefined : deps.store.get('dispatches', d.parent_dispatch_id)
  const viaEdge = behaviorChanged ? undefined : assignComboViaEdge(parent, { dispatchId: d.dispatch_id, behavior: mode }, deps.store.list('dispatches'))
  return viaEdge ?? assignComboDirect(comboStateFor(deps, d), { dispatchId: d.dispatch_id, behavior: mode, targetParticipantId: target })
}

function presetComboOf(d: Dispatch): ComboAssignment | undefined {
  if (d.behavior_combo_instance_id === undefined || d.behavior_node_id === undefined || d.behavior_combo_def_version === undefined) return undefined
  return {
    behavior_combo_instance_id: d.behavior_combo_instance_id, behavior_node_id: d.behavior_node_id, behavior_combo_def_version: d.behavior_combo_def_version,
    ...(d.track === undefined ? {} : { track: d.track }), ...(d.behavior_bound_instance_id === undefined ? {} : { behavior_bound_instance_id: d.behavior_bound_instance_id }),
  }
}
