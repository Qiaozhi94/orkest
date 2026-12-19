/**
 * 输入框的可 @ 对象（F003 T025；F004 编号成员 `#n`）：Room 成员在前，其余执行组合在后。
 * @module @qiaozhi/orkest-core-ui/client/targets
 */
import type { ComboOption, Mention, RoomView } from '@qiaozhi/orkest-core-service/types'

import { memberNameOf } from './copy.ts'
import { participantLabelOf, participantRoleOf } from './dispatch-model.ts'
import { comboOfParticipant, executorOfComboRef } from './timeline-model.ts'

export interface Target {
  readonly key: string
  readonly label: string
  readonly executorId: string | undefined
  readonly comboRef: string | undefined
  readonly mention: Mention
  readonly role?: ReturnType<typeof participantRoleOf>
  readonly disabledReason?: string
}

export function isLeadCandidate(t: Target): boolean {
  return 'participantId' in t.mention && t.disabledReason === undefined && (t.role === undefined || t.role === 'default')
}

export interface FollowedRecipients {
  readonly messageId: string
  readonly targets: readonly Target[]
}

export function currentRecipientsOf(following: FollowedRecipients | undefined, view: Pick<RoomView, 'messages'>, targets: readonly Target[]): readonly Target[] {
  if (following === undefined) return []
  const projected = view.messages.some(m => m.message_id === following.messageId)
  return following.targets.flatMap(previous => {
    const current = targets.find(t => t.key === previous.key)
    if (current !== undefined) return isLeadCandidate(current) ? [current] : []
    return projected || !isLeadCandidate(previous) ? [] : [previous]
  })
}

/**
 * 退出的成员保留在列表里并说明原因。组合只在已有 **active 的默认成员**时才不再单列——
 * 编号成员（验证 / 调研建的）与已 left 的成员不占用组合的默认成员入口，否则验证过的组合在 Room 内再也 @ 不到它的
 * 默认成员（F004-CODE-006）。历史编号与专职检视身份由 dispatch-model 统一判断。
 */
export function targetsOf(view: RoomView, combos: readonly ComboOption[]): readonly Target[] {
  const members = view.participants.filter(p => p.kind === 'agent').map((p): Target => {
    const combo = comboOfParticipant(view, p)
    const name = combo === undefined ? '未命名成员' : memberNameOf(combo)
    return { key: `p:${p.participant_id}`, role: participantRoleOf(view, p), label: participantLabelOf(view, p.participant_id, name), executorId: executorOfComboRef(p.combo_ref), comboRef: p.combo_ref, mention: { participantId: p.participant_id },
      ...(p.state === 'left' ? { disabledReason: '成员已退出此会话' } : {}) }
  })
  const memberRefs = new Set(members.filter(isLeadCandidate).map(t => t.comboRef))
  const fresh = combos.filter(c => !memberRefs.has(c.comboRef)).map((c): Target => ({ key: `c:${c.comboRef}`, label: c.comboLabel, executorId: c.executorId, comboRef: c.comboRef, mention: { comboRef: c.comboRef } }))
  return [...members, ...fresh]
}

/** 首条消息的收件人顺序是用户选择顺序，早期记录再按加入时间回退。 */
export function roomLeadOf(view: Pick<RoomView, 'room' | 'messages' | 'participants'>, targets: readonly Target[]): Target | undefined {
  const members = new Map(targets.flatMap(t => 'participantId' in t.mention && isLeadCandidate(t) ? [[t.mention.participantId, t] as const] : []))
  const chosen = view.room?.lead_participant_id
  if (chosen !== undefined && members.has(chosen)) return members.get(chosen)
  for (const message of [...view.messages].sort((a, b) => a.seq - b.seq)) {
    for (const id of message.mentions) if (members.has(id)) return members.get(id)
  }
  const first = [...view.participants].sort((a, b) => a.joined_at.localeCompare(b.joined_at) || a.participant_id.localeCompare(b.participant_id)).find(p => members.has(p.participant_id))
  return first === undefined ? undefined : members.get(first.participant_id)
}
