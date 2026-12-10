/**
 * send 的行为组合实例归属（F033；F016 T042 起须选时由输入框给出）。每个派工目标各自按「用户直接派工」规则归属（同一条消息里的
 * 目标都基于发送前的状态判定）；上一次同一条发送没走完时取已记录的 intent，不重算（F033-CODE-015，静默失效 #12 / #23）。
 * 须选而未选、选了非候选 → `combo_instance_mismatch`（任何写入之前）。一条消息只有一个「归入」：先按全部（尚未记录的）目标求共同
 * 合法归属（core-domain `jointDirectPickOf`，输入框同口径，F016-CODE-053）——任一目标须选即须选、所选须对每个目标合法、没有共同实例时
 * 提示分开发送；结果与 @ 顺序无关。
 */
import { directCandidatesOf, dispatchIdOf, jointChoiceRejection, jointDirectPickOf, pickComboDirect } from '@qiaozhi/orkest-core-domain'
import type { ComboAssignment, Room, WorkMode } from '@qiaozhi/orkest-core-domain'

import { comboStateFor } from './behavior-source.ts'
import type { DispatchDeps, Rejection, SendInput } from './dispatch-types.ts'
import { reject } from './rejection.ts'

export function assignTargets<T extends { readonly participantId: string }>(
  deps: Pick<DispatchDeps, 'store'>, room: Room, input: SendInput, mode: WorkMode, targets: readonly T[],
  recorded: { readonly targets: readonly { readonly dispatchId?: string; readonly behaviorCombo?: ComboAssignment }[] } | undefined,
): (T & { readonly dispatchId: string; readonly behaviorCombo: ComboAssignment | undefined })[] | Rejection {
  const instances = comboStateFor(deps, room)
  const priorOf = (dispatchId: string) => recorded?.targets.find(x => x.dispatchId === dispatchId)
  const fresh = targets.filter(t => priorOf(dispatchIdOf(input.roomId, input.clientMessageId, t.participantId)) === undefined)
  const joint = jointDirectPickOf(mode, fresh.map(t => directCandidatesOf(instances, mode, t.participantId)))
  const refused = jointChoiceRejection(joint, input.comboInstanceId)
  if (refused !== undefined) return reject('combo_instance_mismatch', refused)
  const plan = []
  for (const t of targets) {
    const dispatchId = dispatchIdOf(input.roomId, input.clientMessageId, t.participantId)
    const prior = priorOf(dispatchId)
    if (prior !== undefined) { plan.push({ ...t, dispatchId, behaviorCombo: prior.behaviorCombo }); continue }
    const pick = pickComboDirect(instances, { dispatchId, behavior: mode, targetParticipantId: t.participantId, ...(input.comboInstanceId === undefined ? {} : { comboInstanceId: input.comboInstanceId }) })
    if (pick.kind === 'needs_pick') return reject('combo_instance_mismatch', '这次派工可以归入不止一个进行中的组合实例，请选择归入哪个（或新开）')
    if (pick.kind === 'mismatch') return reject('combo_instance_mismatch', pick.reason)
    plan.push({ ...t, dispatchId, behaviorCombo: pick.assignment })
  }
  return plan
}
