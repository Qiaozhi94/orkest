/** orkestDispatch 内部共用的只读查询。 */
import { isPrivateCodexExecutor } from '@qiaozhi/orkest-contracts'
import type { Dispatch, ExecutionRef } from '@qiaozhi/orkest-core-domain'
import type { CoreStore } from '@qiaozhi/orkest-core-storage'

import { notLoadedReason } from './availability.ts'
import type { CoreDeps } from './deps.ts'
import type { DispatchDeps } from './dispatch-types.ts'

/** 该 Dispatch 的最新 ExecutionRef（按 sequence）。 */
export function latestExecutionOf(deps: CoreDeps, dispatchId: string): ExecutionRef | undefined {
  return deps.store.list('executions').filter(e => e.dispatch_id === dispatchId).sort((a, b) => b.sequence - a.sequence)[0]
}

/** 推荐确认以用户身份写下的指令仍来源于派工，与用户直接写的消息区分。 */
export function recommendedMessageSourcesOf(store: Pick<CoreStore, 'list'>, dispatchId: string, messageIds: ReadonlySet<string>): readonly Dispatch[] {
  return messageIds.size === 0 ? [] : store.list('dispatches')
    .filter(d => d.dispatch_id !== dispatchId && d.origin !== 'user' && d.source_message_id !== undefined && messageIds.has(d.source_message_id))
}

/**
 * 执行器当前能否被驱动（spec NFR-003 / US-003.3）：插件未加载（`list()` 里没有它）或离线（能力降级 / blocked）
 * → 返回可读原因，调用方整条拒绝、不发起 send / steer——该会话在 Room 内只读。
 */
export async function unavailableReason(deps: DispatchDeps, executorId: string): Promise<string | undefined> {
  const adm = deps.admission?.checkSync(executorId)
  if (adm !== undefined && !adm.allowed) return adm.reason ?? `${executorId} 当前不可派工`
  // 发送路径走缓存判定（CODE-005），不在串行队列里做真实探测。
  if (deps.availability !== undefined) return deps.availability.reasonFor(executorId)
  const listing = (await deps.executors.list()).find(l => l.descriptor.id === executorId)
  if (listing === undefined) return notLoadedReason(executorId)
  if (listing.capabilities.state === 'online') return undefined
  const info = deps.runtimes === undefined ? undefined : (await deps.runtimes.local()).adapters.find(a => a.executorId === executorId)
  // F033 FR-016：状态未知不是离线，不挡。
  if (info?.stateUnknown === true) return undefined
  return `${executorId} 当前不可用（${info?.reason ?? '离线'}）：会话只读`
}

/**
 * F054-CODE-001 / F055 FR-004：已受理轮次的控制可用性（停止 / 审批应答 / 提问作答）。
 * 家族停用或退役等待期间仍按已登记绑定放行原在途控制；清除凭据或移除后拒绝。
 */
export async function controlUnavailableReason(deps: DispatchDeps, execution: Pick<ExecutionRef, 'executor_id' | 'executor_session_id'>): Promise<string | undefined> {
  const ctl = deps.admission?.checkControlSync?.({ executorId: execution.executor_id, sessionId: execution.executor_session_id })
  if (ctl !== undefined && !ctl.allowed) return ctl.reason ?? `${execution.executor_id} 当前不再受理执行控制`
  if (!isPrivateCodexExecutor(execution.executor_id)) {
    if (deps.admission !== undefined && await deps.executors.sessionAlive(execution.executor_session_id).catch(() => false)) return undefined
    return unavailableReason(deps, execution.executor_id)
  }
  if (await deps.executors.capability(execution.executor_id, 'resume') === undefined) return notLoadedReason(execution.executor_id)
  if (await deps.executors.sessionAlive(execution.executor_session_id).catch(() => false)) return undefined
  if (deps.availability?.controlReasonFor !== undefined) return deps.availability.controlReasonFor(execution.executor_id)
  const listing = (await deps.executors.list()).find(l => l.descriptor.id === execution.executor_id)
  if (listing === undefined) return notLoadedReason(execution.executor_id)
  if (listing.capabilities.state === 'online') return undefined
  const info = deps.runtimes === undefined ? undefined : (await deps.runtimes.local()).adapters.find(a => a.executorId === execution.executor_id)
  if (info?.stateUnknown === true) return undefined
  return `${execution.executor_id} 当前不可用（${info?.reason ?? '离线'}）：会话只读`
}
