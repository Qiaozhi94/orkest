/**
 * F014 T025（spec FR-016 / DR-004；design §5「带摘要换会话」）——发起、撤销与结算写请求。交付时的消费在 `delivery.ts` / `delivery-context.ts`。
 *
 * 摘要派工是普通 Dispatch（`purpose = session_summary`、行为「讨论」、不写用户消息、不归入行为组合），恒续用旧会话。结算为 completed 才写 `session_rotation`：
 * 写入挂在终态钩子上，通知前崩溃由启动时的 {@link settleMissedRotations} 补（按请求里的摘要 id 幂等；已撤销的不复活）。
 */
import { dispatchIdOf, dispatchStartOperationIdOf, executionIdOf, inFlightDispatchOf, previousDeliveredDispatchOf } from '@qiaozhi/orkest-core-domain'
import type { Dispatch, RoomParticipant } from '@qiaozhi/orkest-core-domain'

import type { DispatchDeps, Rejection } from './dispatch-types.ts'
import { latestExecutionOf } from './queries.ts'
import { reject } from './rejection.ts'
import { putIfAbsent } from './room-writer.ts'
import { scopeWritable } from './scope-gate.ts'
import { tierGate } from './tier-gate.ts'

/** 固定指令（不写文件、不调 handoff）。 */
export const SESSION_SUMMARY_INSTRUCTION = [
  '我们要把这个任务换到一个新会话继续。请写一份交接摘要，新会话只看得到它：',
  '目标；已完成；未完成；关键决定及理由；涉及的文件与命令；注意事项。',
  '只写摘要本身，不改任何文件，不调用 handoff。',
].join('\n')

export const SUMMARY_UNREADABLE_DETAIL = '交接摘要读不出，已取消换会话；这条派工没有发出，可以直接重发'
export const SUMMARY_SESSION_GONE_DETAIL = '原会话不可用，写不了摘要'

export interface RotateInput { readonly roomId: string; readonly participantId: string; readonly idempotencyKey: string }
export interface CancelRotationInput { readonly roomId: string; readonly participantId: string }

/**
 * 队列内：校验并建摘要派工（启动窗口与普通派工相同，可撤销）。
 * @param onCreated - 建出 pending_start 的派工时调用（开启动窗口）。
 */
export type RotateOutcome = { readonly ok: true; readonly dispatch: Dispatch } | Rejection

export async function rotateInQueue(deps: DispatchDeps, input: RotateInput, onCreated: (d: Dispatch) => void): Promise<RotateOutcome> {
  const { store, operations, now } = deps
  const room = store.get('rooms', input.roomId)
  if (room === undefined) return reject('room_not_found', `会话不存在：${input.roomId}`)
  const participant = store.get('participants', input.participantId)
  if (participant === undefined || participant.room_id !== input.roomId || participant.kind !== 'agent' || participant.state !== 'active') return reject('participant_not_found', '这个成员不在当前会话里')
  const dispatchId = dispatchIdOf(input.roomId, `rotate:${input.idempotencyKey}`, input.participantId)
  const existing = store.get('dispatches', dispatchId)
  if (existing !== undefined) return { ok: true, dispatch: existing }
  const closed = scopeWritable(store, input.roomId) // #40
  if (closed !== undefined) return closed
  const dispatches = store.list('dispatches')
  if (inFlightDispatchOf(input.participantId, dispatches) !== undefined) return reject('participant_busy', '这个成员正在执行，等当前执行结束后再换会话')
  const prev = previousDeliveredDispatchOf(input.participantId, dispatches, store.list('executions'))
  if (prev === undefined) return reject('no_session', '这个成员还没有会话，不需要换')
  const tierBlocked = await tierGate(deps, { roomId: input.roomId }, [prev.combo_snapshot.combo_ref]) // F052 FR-011（与 #40 同一张入口表）
  if (tierBlocked !== undefined) return tierBlocked
  if (await deps.executors.capability(prev.combo_snapshot.executor_id ?? '', 'resume') !== true) return reject('resume_unsupported', '该执行器不能跨进程续接，换会话不起作用')
  const at = now()
  await operations.begin({
    operation_id: dispatchStartOperationIdOf(dispatchId), kind: 'dispatch_start', room_id: input.roomId, dispatch_id: dispatchId, participant_id: input.participantId,
    intent: { execution_id: executionIdOf(dispatchId) },
  }, at)
  const dispatch = await putIfAbsent(store, 'dispatches', dispatchId, {
    dispatch_id: dispatchId, room_id: input.roomId, ...(room.task_id === undefined ? {} : { task_id: room.task_id }),
    origin: 'user', purpose: 'session_summary', mode: 'discuss', target_participant_id: input.participantId, combo_snapshot: prev.combo_snapshot,
    instruction: SESSION_SUMMARY_INSTRUCTION, context_sources: [], adoption: 'pending', state: 'pending_start', idempotency_key: dispatchId, created_at: at,
  })
  await putIfAbsent(store, 'idempotency', dispatchId, { idempotency_key: dispatchId, kind: 'dispatch', object_id: dispatchId, created_at: at })
  if (dispatch.state === 'pending_start') onCreated(dispatch)
  return { ok: true, dispatch }
}

/** 撤销待生效的请求（写 `voided_at`，幂等；没有请求也算成功）。 */
export async function cancelRotationInQueue(deps: DispatchDeps, input: CancelRotationInput): Promise<{ readonly ok: true } | Rejection> {
  const participant = deps.store.get('participants', input.participantId)
  if (participant === undefined || participant.room_id !== input.roomId) return reject('participant_not_found', '这个成员不在当前会话里')
  await voidRotation(deps, participant)
  return { ok: true }
}

/** 作废请求（撤销、摘要读不出）。已作废的不再写。 */
export async function voidRotation(deps: Pick<DispatchDeps, 'store' | 'now'>, participant: RoomParticipant): Promise<void> {
  const r = participant.session_rotation
  if (r === undefined || r.voided_at !== undefined) return
  await deps.store.put('participants', { ...participant, session_rotation: { ...r, voided_at: Date.parse(deps.now()) } })
}

/** 结算为 completed 才换（失败 / 停止 / 结果未知不写，FR-016）。 */
function summaryCompleted(deps: Pick<DispatchDeps, 'store'>, d: Dispatch): boolean {
  return d.purpose === 'session_summary' && d.state === 'settled' && latestExecutionOf(deps as DispatchDeps, d.dispatch_id)?.observed_state === 'completed'
}

/** 摘要派工结算：写请求（覆盖更早的；同一条不重写，所以撤销不被补写覆盖）；成员已离开则不写。 */
export async function applySummaryOutcome(deps: Pick<DispatchDeps, 'store' | 'now'>, d: Dispatch): Promise<void> {
  if (!summaryCompleted(deps, d)) return
  const participant = deps.store.get('participants', d.target_participant_id)
  if (participant === undefined || participant.state !== 'active') return
  const requestedAt = Date.parse(d.settled_at ?? deps.now())
  const r = participant.session_rotation
  if (r !== undefined && (r.summary_dispatch_id === d.dispatch_id || r.requested_at > requestedAt)) return
  await deps.store.put('participants', { ...participant, session_rotation: { summary_dispatch_id: d.dispatch_id, requested_at: requestedAt } })
}

/** 启动补写：摘要已结算而通知前崩溃。 */
export async function settleMissedRotations(deps: Pick<DispatchDeps, 'store' | 'now'>): Promise<void> {
  const summaries = deps.store.list('dispatches').filter(d => d.purpose === 'session_summary' && d.state === 'settled').sort((a, b) => (a.settled_at ?? '').localeCompare(b.settled_at ?? ''))
  for (const d of summaries) await applySummaryOutcome(deps, d)
}
