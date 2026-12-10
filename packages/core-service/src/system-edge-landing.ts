/**
 * F016 T043 — 检视通过沿系统出边落推荐（spec `FR-010`；design §5 推进机制 2）。挂在落推荐（recommendation-landing.ts）之后：
 *
 * 「验证」实例的检视派工结算、`verdictOf === 'pass'`（成员 `done`）、所在节点的 pass 边是系统出边且指向组合内节点（执行）时，
 * 按该边落推荐：来源 `system_recommended`（rule `system_edge`）、行为 = 目标节点行为、不给目标成员（冷启动行为在确认时映射为
 * 新编号成员）、系统指令模板、归属预置（同实例的目标节点、轨道、沿用绑定）、`target_defaulted`。组合（缺省目标）：检视组合的执行器在
 * 命令证据白名单内则沿用，否则目录里第一个白名单内的可用组合；都没有 → 不落推荐，由派生提醒 `verify_needs_user` 交给用户。
 * 确定性 id（同一检视同一出边只有一条），重跑安全。
 */
import { COMMAND_EVIDENCE_EXECUTORS } from '@qiaozhi/orkest-contracts'
import { systemPassTargetOf, verdictOf } from '@qiaozhi/orkest-core-domain'
import type { Dispatch, HandoffSuggestion } from '@qiaozhi/orkest-core-domain'

import { comboSelectable } from './combo-selectable.ts'
import type { ComboFact, Rejection } from './dispatch-types.ts'
import { executorOfCombo } from './policies.ts'
import type { ProposeInput } from './recommendation.ts'

/** 系统落「执行」推荐时的指令模板。 */
export const EXECUTE_INSTRUCTION = '按命令清单执行；不改写命令，失败时用 handoff 的 evidence.failure_class 给出分类与依据'

const CAN_EVIDENCE: ReadonlySet<string> = new Set(COMMAND_EVIDENCE_EXECUTORS)

export interface SystemEdgeDeps {
  readonly comboFacts: () => Promise<readonly ComboFact[]>
  readonly propose: (input: ProposeInput) => Promise<Dispatch | Rejection>
}

/** 处理一个终态派工的系统 pass 边；不适用时什么都不做。 */
export async function landSystemPass(deps: SystemEdgeDeps, d: Dispatch, suggestions: readonly HandoffSuggestion[]): Promise<void> {
  if (d.mode !== 'verify' || verdictOf(d, suggestions) !== 'pass' || d.behavior_combo_instance_id === undefined) return
  const target = systemPassTargetOf(d.behavior_combo_def_version, d.behavior_node_id)
  if (target === undefined) return
  const comboRef = await defaultComboOf(deps, d.combo_snapshot.combo_ref)
  if (comboRef === undefined) return // 没有能取证的执行组合：verify_needs_user（attention-derive）
  const bound = d.behavior_bound_instance_id
  const proposed = await deps.propose({
    roomId: d.room_id, origin: 'system_recommended', sourceId: `edge:${d.dispatch_id}:pass`, parentDispatchId: d.dispatch_id,
    comboRef, mode: target.node.behavior, instruction: EXECUTE_INSTRUCTION, targetDefaulted: true,
    recommendation: { source: 'system', action: 'next_member', rule: 'system_edge', reason: '检视通过：按命令清单执行' },
    behaviorCombo: {
      behavior_combo_instance_id: d.behavior_combo_instance_id, behavior_node_id: target.node.id, behavior_combo_def_version: target.def.version,
      ...(target.node.track === undefined ? {} : { track: target.node.track }), ...(bound === undefined ? {} : { behavior_bound_instance_id: bound }),
    },
  })
  if ('ok' in proposed) console.error(`[orkest] 检视 ${d.dispatch_id} 的系统出边推荐没有落下：${proposed.code} ${proposed.message}`)
}

/** 缺省目标组合：检视组合在白名单内则沿用，否则目录里第一个白名单内的可用组合。 */
async function defaultComboOf(deps: SystemEdgeDeps, reviewCombo: string | undefined): Promise<string | undefined> {
  const facts = await deps.comboFacts()
  const usable = (ref: string) => CAN_EVIDENCE.has(executorOfCombo(ref)) && comboSelectable(facts, ref) // 缺席即不可用（F016-CODE-021）
  if (reviewCombo !== undefined && usable(reviewCombo)) return reviewCombo
  return facts.find(f => f.available && CAN_EVIDENCE.has(executorOfCombo(f.comboRef)))?.comboRef
}
