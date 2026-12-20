/**
 * T016 / FR-011 —— `send` 的在飞分流与引导投递（自 `send.ts` 拆出，文件行数上限）：目标成员不在飞 → 派工；在飞且可引导 → 引导；
 * 其余在飞情形整条拒绝。
 */
import { EXECUTOR_PLUGIN_CATALOG, unsupportedCopyOf } from '@qiaozhi/orkest-contracts'
import { ExecutorServiceError } from '@qiaozhi/orkest-contracts'
import { dispatchIdOf, inFlightDispatchOf, steerOperationIdOf } from '@qiaozhi/orkest-core-domain'
import type { Dispatch, ExecutionRef } from '@qiaozhi/orkest-core-domain'

import type { DispatchDeps, Rejection, SendInput } from './dispatch-types.ts'
import { latestExecutionOf, unavailableReason } from './queries.ts'
import { reject } from './rejection.ts'
import type { Target } from './send.ts'

export interface SteerTarget extends Target {
  readonly dispatch: Dispatch
  readonly execution: ExecutionRef
}

/**
 * FR-011：按在飞判定分流。不在飞 → 派工；在飞且可引导（submitted、执行 running / waiting_approval / waiting_input（F008）、
 * steer_followup = true）→ 引导；其余在飞情形 → 整条拒绝（一条消息只要有一个在飞成员不可引导就整条拒绝）。
 */
export async function classify(deps: DispatchDeps, input: SendInput, targets: readonly Target[]): Promise<{ dispatch: Target[]; steer: SteerTarget[] } | Rejection> {
  const others = deps.store.list('dispatches')
  const out = { dispatch: [] as Target[], steer: [] as SteerTarget[] }
  // 执行器不可用（插件未加载 / 离线）→ 整条拒绝：Core 不驱动它的会话（NFR-003）。
  for (const t of targets) {
    const reason = await unavailableReason(deps, t.combo.executorId)
    if (reason !== undefined) return reject('executor_unavailable', reason)
  }
  for (const t of targets) {
    const own = dispatchIdOf(input.roomId, input.clientMessageId, t.participantId)
    const busy = inFlightDispatchOf(t.participantId, others.filter(d => d.dispatch_id !== own))
    if (busy === undefined) { out.dispatch.push(t); continue }
    const who = t.combo.comboLabel
    // F062：专职检视成员在飞时一律拒绝并发，不静默转 steer（防止丢弃新一轮检视对象与上下文装配）。
    if (t.member === 'reviewer') return reject('member_in_flight', `${who} 正在执行检视，请等本轮结束或先停止后再发起下一轮检视`)
    if (busy.state === 'pending_start') return reject('member_in_flight', `${who} 正在启动，请撤销或等它指派后再追加`)
    const e = latestExecutionOf(deps, busy.dispatch_id)
    if (e === undefined || e.observed_state === 'starting') return reject('member_in_flight', `${who} 正在启动，请等它开始执行后再追加`)
    if (e.observed_state === 'unknown') return reject('member_in_flight', `${who} 状态未知：请先重新探测或放弃这次执行`)
    if (e.observed_state !== 'running' && e.observed_state !== 'waiting_approval' && e.observed_state !== 'waiting_input') return reject('member_in_flight', `${who} 本轮正在收尾，稍后再派工`)
    if (await deps.executors.capability(e.executor_id, 'steer_followup') !== true) {
      // F014 T024（AC-004）：原因与运行时能力位表逐字一致（同一事实、同一函数）。
      const listing = (await deps.executors.list().catch(() => [])).find(l => l.descriptor.id === e.executor_id)
      const reasons = Object.fromEntries((listing?.capabilities.details ?? []).map(d => [d.id, d.reason]))
      const name = EXECUTOR_PLUGIN_CATALOG.find(k => k.executorId === e.executor_id)?.displayName ?? e.executor_id
      return reject('member_in_flight', `${unsupportedCopyOf(name, reasons, 'steer_followup')}。等本轮结束或先停止`)
    }
    out.steer.push({ ...t, dispatch: busy, execution: e })
  }
  return out
}

/** 给一个在飞成员登记并投递引导（DR-011：每个目标一条 steer operation，投递结果记在 operation 上）。 */
export async function steerOne(deps: DispatchDeps, roomId: string, messageId: string, body: string, t: SteerTarget): Promise<void> {
  const { operations, now } = deps
  const opId = steerOperationIdOf(messageId, t.participantId)
  const fresh = operations.get(opId) === undefined
  await operations.begin({
    operation_id: opId, kind: 'steer', room_id: roomId, message_id: messageId, participant_id: t.participantId,
    dispatch_id: t.dispatch.dispatch_id, execution_id: t.execution.execution_id, intent: { session_id: t.execution.executor_session_id },
  }, now())
  // 只投递一次：重放到这里时 operation 已存在，不再二次投递（结果未知的由重启对账如实标注）。
  if (!fresh) return
  try {
    await deps.executors.steer({ sessionId: t.execution.executor_session_id, message: body })
    await operations.settle(opId, 'delivered', now())
  } catch (error) {
    await operations.fail(opId, error instanceof ExecutorServiceError ? error.code : 'protocol', now())
  }
}
