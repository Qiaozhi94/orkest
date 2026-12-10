/**
 * 输入框的可 @ 对象（F003 T025；F004 编号成员 `#n`）：Room 里 active 的 agent 成员在前，其余执行组合在后。
 * @module @qiaozhi/orkest-core-ui/client/targets
 */
import type { ComboOption, Mention, RoomView } from '@qiaozhi/orkest-core-service/types'

import { memberNameOf } from './copy.ts'
import { memberOrdinalOf, memberOriginOf } from './dispatch-model.ts'
import { comboOfParticipant, executorOfComboRef } from './timeline-model.ts'

export interface Target {
  readonly key: string
  readonly label: string
  readonly executorId: string | undefined
  readonly comboRef: string | undefined
  readonly mention: Mention
}

/**
 * 可 @ 的对象：Room 里 active 的 agent 成员在前，其余执行组合在后。组合只在已有 **active 的默认成员**时才不再单列——
 * 编号成员（验证 / 调研建的）与已 left 的成员不占用组合的默认成员入口，否则验证过的组合在 Room 内再也 @ 不到它的
 * 默认成员（F004-CODE-006）。编号成员的判定同 dispatch-model：首条派工是验证 / 调研。
 */
export function targetsOf(view: RoomView, combos: readonly ComboOption[]): readonly Target[] {
  const members = view.participants.filter(p => p.kind === 'agent' && p.state === 'active').map((p): Target => {
    const combo = comboOfParticipant(view, p)
    const n = memberOrdinalOf(view, p.participant_id)
    const name = combo === undefined ? p.participant_id : memberNameOf(combo)
    return { key: `p:${p.participant_id}`, label: n === undefined ? name : `${name} #${n}`, executorId: executorOfComboRef(p.combo_ref), comboRef: p.combo_ref, mention: { participantId: p.participant_id } }
  })
  const memberRefs = new Set(view.participants
    .filter(p => p.kind === 'agent' && p.state === 'active' && memberOriginOf(view, p.participant_id) === undefined)
    .map(p => p.combo_ref).filter((r): r is string => r !== undefined))
  const fresh = combos.filter(c => !memberRefs.has(c.comboRef)).map((c): Target => ({ key: `c:${c.comboRef}`, label: c.comboLabel, executorId: c.executorId, comboRef: c.comboRef, mention: { comboRef: c.comboRef } }))
  return [...members, ...fresh]
}
