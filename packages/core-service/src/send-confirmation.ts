/** F056-CODE-009：推荐确认和普通发送在派工队列内抢占同一持久键。 */
import { effectiveTaskOf, dispatchStartOperationIdOf, sendOperationIdOf } from '@qiaozhi/orkest-core-domain'
import type { Dispatch, Operation } from '@qiaozhi/orkest-core-domain'
import type { DispatchDeps, Rejection, SendInput } from './dispatch-types.ts'
import type { ConfirmIntent } from './recommendation.ts'
import { fingerprintOf, type SendIntent } from './send.ts'
import { invalidReply } from './reply-source.ts'
import { reject } from './rejection.ts'

export function conflictingSend(deps: DispatchDeps, input: SendInput): boolean {
  const op = deps.operations.get(sendOperationIdOf(input.roomId, input.clientMessageId))
  return op !== undefined && (op.intent as SendIntent | undefined)?.fingerprint !== fingerprintOf(input)
}

export async function reserveConfirmation(deps: DispatchDeps, d: Dispatch, input: SendInput, confirmation: ConfirmIntent): Promise<ConfirmIntent | Rejection> {
  const c = confirmation.confirm
  const fingerprint = fingerprintOf(input)
  const intent: SendIntent = {
    fingerprint, body: input.body, confirmation,
    targets: [{ participantId: c.target_participant_id, action: 'dispatch', dispatchId: d.dispatch_id }],
  }
  const op = await deps.operations.begin({
    operation_id: sendOperationIdOf(d.room_id, input.clientMessageId), kind: 'send', room_id: d.room_id,
    message_id: c.message!.message_id, dispatch_id: d.dispatch_id, intent,
  }, deps.now())
  const recorded = op.intent as SendIntent
  if (recorded.fingerprint !== fingerprint || !recorded.confirmation || op.dispatch_id !== d.dispatch_id) {
    return reject('idempotency_conflict', '同一客户端消息 id 已用于另一条消息或推荐')
  }
  return recorded.confirmation
}

/** 占键后崩溃时先恢复确认意图，后续 recoverStart 统一补消息、成员和派工，绝不重发。 */
export async function recoverConfirmation(deps: DispatchDeps, op: Operation, intent: ConfirmIntent): Promise<void> {
  const id = op.dispatch_id!
  await deps.operations.begin({
    operation_id: dispatchStartOperationIdOf(id), kind: 'dispatch_start', room_id: op.room_id!,
    dispatch_id: id, participant_id: intent.confirm.target_participant_id, intent,
  }, op.created_at)
  await deps.operations.settle(op.operation_id, 'settled', deps.now())
}

/** 与补附推荐共用派工队列。同步核实后直接写意图，不在两个队列间互等。 */
export function checkConfirmationSources(deps: DispatchDeps, d: Dispatch, input: import('./recommendation.ts').ConfirmInput): Rejection | undefined {
  const invalid = invalidReply(deps, d.room_id, input.send?.replyTo)
  if (invalid) return reject('invalid_input', invalid)
  const brief = d.finding_brief
  // F016 的直接确认（含插件停用时的恢复）不经过输入框固定来源协议。
  if (!input.send || input.overrides?.dropFindingBrief) return
  const versions = input.send?.findingVersions
  if (brief === undefined && versions === undefined) return
  const task = effectiveTaskOf(d, deps.store.list('rooms'))
  try {
    if (task && brief && deps.verifyFindingBrief?.(task, brief, versions) === true) return
  } catch { /* 服务卸载或存储不可读，保留推荐及草稿。 */ }
  return reject('precondition_changed', '固定来源已变化或无法核实，请重新查看发现后再发送', 'finding_changed')
}
