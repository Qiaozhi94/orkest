/**
 * F016 T042 — 输入框的「归入」选择（spec `IR-008` / `UX-008`；design §5 推进机制 4）。
 *
 * 每个 @ 目标的候选 = 下一节点行为与本次行为相同的进行中实例（回到原作者的节点：@ 的**成员**须是原作者——F016-CODE-047，与 Core
 * `acceptsDirect` 按参与者比较同口径；按组合 @ 时 Core 映射为该组合的默认成员，只在原作者就是默认成员时算）。一条消息只有一个
 * 「归入」、对所有目标生效（F016-CODE-053）：按**全部** @ 目标交给 core-domain `jointDirectPickOf`（Core send 的同一个判定）——
 * 任一目标须选（候选里有「验证」实例、或非验证候选多于一个）就显示「归入」，只列对每个目标都是候选的实例与能新开时的「新开」；
 * 没有共同实例 → 提示分开发送，未选不能发送。Core send 仍会校验（选了非共同候选 → `combo_instance_mismatch`）。
 * core-domain 是无 `apply` 的库包，客户端可直接引用（静默失效 #5 只禁插件互相 value-import）。
 * @module @qiaozhi/orkest-core-ui/client/instance-pick
 */
import { COMBO_PICK_DIVERGENT_TEXT, canonicalBehaviorOf, jointDirectPickOf } from '@qiaozhi/orkest-core-domain'
import type { ComboInstanceView, Mention, RoomView } from '@qiaozhi/orkest-core-service/types'

import { stampTextOf } from './views/task/task-header-model.ts'
import type { WorkMode } from './dispatch-model.ts'

export type InstancePick =
  | { readonly required: false }
  | { readonly required: true; readonly options: readonly { readonly id: string; readonly label: string }[]; readonly divergent?: true }

/** 「新开」的取值（与 `SendInput.comboInstanceId` 同）。 */
export const NEW_INSTANCE = 'new'

/** @ 的对象：输入框的 `Target`（组合 + 提及）。只给组合串时按组合比较（旧调用方式，无法区分同组合的不同成员）。 */
export type PickTarget = string | { readonly comboRef: string | undefined; readonly mention: Mention } | undefined

/** 回到原作者的节点：@ 的对象是不是原作者。 */
function isAuthor(i: ComboInstanceView, target: PickTarget): boolean {
  if (i.nextAuthorParticipantId === undefined && i.nextAuthorComboRef === undefined) return true
  if (target === undefined) return false
  if (typeof target === 'string' || i.nextAuthorParticipantId === undefined) return i.nextAuthorComboRef === (typeof target === 'string' ? target : target.comboRef)
  const m = target.mention
  return 'participantId' in m ? m.participantId === i.nextAuthorParticipantId : i.nextAuthorDefault === true && i.nextAuthorComboRef === m.comboRef
}

/** 一个 @ 目标的候选（与 core-domain `directCandidatesOf` 同口径，只是按投影判断原作者）。 */
function candidatesOf(view: Pick<RoomView, 'comboInstances'>, behavior: WorkMode, target: PickTarget): ComboInstanceView[] {
  const b = canonicalBehaviorOf(behavior)
  return b === undefined ? [] : (view.comboInstances ?? []).filter(i => !i.ended && canonicalBehaviorOf(i.nextBehavior) === b && isAuthor(i, target))
}

type PickView = Pick<RoomView, 'comboInstances'> & {
  readonly dispatches?: readonly Pick<RoomView['dispatches'][number], 'dispatch_id' | 'instruction'>[]
}

/** 同一任务的其他会话也可能有候选，只使用当前会话可见的派工内容。 */
function instanceOptions(instances: readonly ComboInstanceView[], view: PickView) {
  const names = instances.map(i => `${i.comboLabel} · ${i.nextNodeLabel ?? i.nextNodeId ?? ''}`)
  const labels = instances.map((instance, index) => {
    const name = names[index]!
    if (names.indexOf(name) === names.lastIndexOf(name)) return name
    const lastId = instance.dispatchIds.at(-1)
    const instruction = view.dispatches?.find(d => d.dispatch_id === lastId)?.instruction
    const chars = Array.from(instruction?.trim().replace(/\s+/gu, ' ') ?? '')
    const brief = chars.length > 16 ? chars.slice(0, 16).join('') + '…' : chars.join('')
    const stamp = instance.lastActivityAt && stampTextOf(instance.lastActivityAt)
    return [name, stamp, brief].filter(Boolean).join(' · ')
  })
  return instances.map(({ id }, index) => {
    const label = labels[index]!
    // 同秒、相同摘要或历史缺失时保留可辨认的选择顺序，提交仍按实例身份。
    return { id, label: labels.indexOf(label) === labels.lastIndexOf(label) ? label : `${label}（选项 ${index + 1}）` }
  })
}

/** `targets`：这条消息 @ 的全部目标（单个目标也可直接传）。 */
export function instancePickOf(view: PickView, behavior: WorkMode, targets: PickTarget | readonly PickTarget[]): InstancePick {
  const list: readonly PickTarget[] = Array.isArray(targets) ? targets : [targets as PickTarget]
  const joint = jointDirectPickOf(behavior, list.map(t => candidatesOf(view, behavior, t)))
  if (!joint.required) return { required: false }
  return {
    required: true,
    options: [
      ...instanceOptions(joint.common, view),
      ...(joint.canStartNew ? [{ id: NEW_INSTANCE, label: '新开' }] : []),
    ],
    ...(joint.divergent ? { divergent: true as const } : {}),
  }
}

/** 「归入」一行旁的提示：没有共同实例 → 分开发送（能新开时补一句）；否则未选时提醒先选。 */
export function instancePickHintOf(pick: InstancePick, value: string | undefined): string | undefined {
  if (!pick.required) return undefined
  if (pick.divergent === true) return pick.options.some(o => o.id === NEW_INSTANCE) ? `${COMBO_PICK_DIVERGENT_TEXT}（或都选「新开」，各开一个实例）` : COMBO_PICK_DIVERGENT_TEXT
  return value === undefined ? '选好归入哪个实例（或新开）才能发送' : undefined
}
