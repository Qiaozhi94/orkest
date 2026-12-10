/**
 * F016-CODE-053（`IR-008` / `UX-008`；design §5 推进机制 4）——用户直接派工的候选与「归入」的共同口径。
 *
 * 一条消息可 @ 多位成员，但只有一个「归入」（`SendInput.comboInstanceId`，对所有目标生效）。Core send（`send-assignment.ts`）与输入框
 * （core-ui `instance-pick.ts`，按投影算出每个目标的候选）都经这里判定，避免两份逻辑漂移；单个目标的归属仍由 `pickComboDirect` 给出。
 */
import { BEHAVIOR_PROFILE, canonicalBehaviorOf } from './behavior-profile.ts'
import { BEHAVIOR_COMBO, comboEntryFor } from './behavior-combo.ts'
import type { ComboInstance } from './combo-state.ts'
import type { WorkMode } from './model.ts'

const VERIFY_COMBO = BEHAVIOR_COMBO.verify.id

/** 实例能接下这次派工：进行中、下一节点行为相同；回到原作者的节点时目标须是原作者。 */
function acceptsDirect(i: ComboInstance, behavior: WorkMode, targetParticipantId: string): boolean {
  return !i.ended && i.next !== undefined && canonicalBehaviorOf(i.next.behavior) === behavior && (i.next.author === undefined || i.next.author === targetParticipantId)
}

const NEEDS_PICK_TEXT = '这次派工可以归入不止一个进行中的组合实例，请选择归入哪个（或新开）'
export const NOT_CANDIDATE_TEXT = '所选实例已结束或下一步不是这个行为，请重新选择'
/** F016-CODE-053：同一条消息里的目标没有共同可归入的实例。 */
export const COMBO_PICK_DIVERGENT_TEXT = '这些成员的归属不同，请分开发送'
export const cannotStartNewText = (behavior: WorkMode): string => `「${BEHAVIOR_PROFILE[canonicalBehaviorOf(behavior) ?? behavior].label}」不能新开实例`

/** 一个目标的直接派工候选：进行中、下一节点行为相同；回到原作者的节点时目标须是原作者（保持 `instances` 的顺序）。 */
export function directCandidatesOf(instances: readonly ComboInstance[], behavior: WorkMode, targetParticipantId: string): ComboInstance[] {
  const b = canonicalBehaviorOf(behavior)
  return b === undefined ? [] : instances.filter(i => acceptsDirect(i, b, targetParticipantId))
}

/** 一个目标的候选须显式选择：含「验证」实例（永不自动归入），或非验证候选多于一个。 */
export function needsInstancePick(candidates: readonly { readonly comboId: string }[]): boolean {
  const plain = candidates.filter(i => i.comboId !== VERIFY_COMBO)
  return plain.length < candidates.length || plain.length > 1
}

/**
 * F016-CODE-053：一条消息 @ 多位成员、只有一个「归入」（`SendInput.comboInstanceId` 对所有目标生效）时的共同口径——Core send 与
 * 输入框共用（输入框按投影算出每个目标的候选再交给这里）。
 * - `required`：任一目标须选 → 整条消息须选（「多候选须显式选择」不变）；
 * - `common`：对**每个**目标都是候选的实例（保持实例顺序，因而与 @ 顺序无关）——选它，逐目标校验都通过；
 * - `canStartNew`：「新开」对每个目标同时合法（各目标各开一个以自己派工为起点的实例，与目标无关，只看行为）；
 * - `divergent`：须选而没有共同实例 → 「这些成员的归属不同，请分开发送」（能新开时仍可都选「新开」）。
 * 不属任何内置组合的行为（并行调研）→ 不须选。
 */
export interface JointDirectPick<I> {
  readonly behavior: WorkMode
  readonly targets: number
  readonly required: boolean
  readonly common: readonly I[]
  /** 只对部分目标是候选的实例 id（选它 → 分开发送）。 */
  readonly partial: readonly string[]
  readonly canStartNew: boolean
  readonly divergent: boolean
}

export function jointDirectPickOf<I extends { readonly id: string; readonly comboId: string }>(behavior: WorkMode, perTarget: readonly (readonly I[])[]): JointDirectPick<I> {
  const b = canonicalBehaviorOf(behavior)
  const base = { behavior, targets: perTarget.length, canStartNew: comboEntryFor(b) !== undefined }
  if (b === undefined) return { ...base, required: false, common: [], partial: [], divergent: false }
  const inAll = (id: string) => perTarget.every(list => list.some(x => x.id === id))
  const common = (perTarget[0] ?? []).filter(i => inAll(i.id))
  const partial = [...new Set(perTarget.flat().map(i => i.id))].filter(id => !inAll(id))
  const required = perTarget.some(needsInstancePick)
  return { ...base, required, common, partial, divergent: required && common.length === 0 }
}

/**
 * 按共同口径校验这条消息的「归入」（Core send 在逐目标归属之前调用；被拒时任何记录都不写）：通过 → undefined，否则返回拒绝原因。
 * 未选：须选 → 「须选」或「分开发送」；选「新开」：行为不能新开 → 拒；选了实例：须是共同实例（只对部分目标是候选 → 分开发送，
 * 对谁都不是 → 已结束 / 行为不符）。
 */
export function jointChoiceRejection(joint: JointDirectPick<{ readonly id: string }>, comboInstanceId?: string): string | undefined {
  if (canonicalBehaviorOf(joint.behavior) === undefined || joint.targets === 0) return undefined
  if (comboInstanceId === undefined) return !joint.required ? undefined : joint.divergent ? COMBO_PICK_DIVERGENT_TEXT : NEEDS_PICK_TEXT
  if (comboInstanceId === 'new') return joint.canStartNew ? undefined : cannotStartNewText(joint.behavior)
  if (joint.common.some(i => i.id === comboInstanceId)) return undefined
  return joint.partial.includes(comboInstanceId) ? COMBO_PICK_DIVERGENT_TEXT : NOT_CANDIDATE_TEXT
}
