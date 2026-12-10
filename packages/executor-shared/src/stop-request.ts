/**
 * 下达一次停止（`agent.cancel` 的执行器侧，F035-CODE-003 / 006 / 007）与「这次停止是不是 dsh 归档下达的」的归因。
 *
 * 每次停止有一个身份：发起时的执行 id + 本次请求号（执行 id 在发起当下从遥测取，不在 Promise 拒绝时取——拒绝可能晚于下一次执行
 * 开始）。适配器的 `stop()` 被拒时不只写日志，再发 `stop-failed`（同一身份）。
 *
 * 归档归因在**发布时点**定下：dsh 以 `ctx.parallel('workspace/session-stop')` 广播，全部监听器的同步部分在同一同步轮里依次执行——
 * 上游 `AgentRegistry` 的监听器调 `agent.cancel`，本层的监听器调 `noteArchiveStop`，先后取决于注册顺序。两者在同一同步轮里相遇
 * （任一先到，另一方在本轮的微任务之前到），就发 `stop-archived`（该次请求的身份）。不在 Core 消费事件时推断「广播之后第一个请求」：
 * Core 的串行队列积压时，上一次广播发出的请求可能晚于本次广播才被处理（F035-CODE-007 Round 4）。
 *
 * 簿记按会话 id、只活到本同步轮结束（微任务清掉），不跨轮残留，所以放在模块里，不随 agent / 注册表实例走。
 */
import { stampEvent, stopArchivedEvent, stopFailedEvent } from '@qiaozhi/orkest-contracts'
import type { ExecutorEventDraft } from '@qiaozhi/orkest-contracts'

import type { ExecutorAgentOptions } from './agent-types.ts'
import { toRejection } from './delivery.ts'

/** 本同步轮里已下达、尚未归因的停止（会话 id → 发出 `stop-archived` 的回调）。 */
const cancelledThisTurn = new Map<string, () => void>()
/** 本同步轮里已收到归档广播、还没等到 cancel 的会话。 */
const archivingThisTurn = new Set<string>()

function untilTurnEnds(clear: () => void): void {
  queueMicrotask(clear)
}

/**
 * dsh 归档广播 `workspace/session-stop` 的同步监听：本轮已下达过停止 → 归因给它；否则等本轮里随后的 cancel。
 * @param sessionId - 被归档的会话。
 */
export function noteArchiveStop(sessionId: string): void {
  const attribute = cancelledThisTurn.get(sessionId)
  if (attribute !== undefined) {
    cancelledThisTurn.delete(sessionId)
    attribute()
    return
  }
  if (archivingThisTurn.has(sessionId)) return
  archivingThisTurn.add(sessionId)
  untilTurnEnds(() => { archivingThisTurn.delete(sessionId) })
}

/**
 * @param deps - agent 的会话 id、执行器、遥测、事件出口与日志。
 * @param agentId - 日志用的 agent id。
 * @param requestId - 本次停止请求号（agent 内单调递增，带 agent id 前缀）。
 */
export function requestStop(deps: Pick<ExecutorAgentOptions, 'sessionId' | 'executor' | 'telemetry' | 'onEvent' | 'log' | 'now'>, agentId: string, requestId: string): void {
  const identity = { executionId: deps.telemetry.currentExecutionId, requestId }
  const emit = (draft: ExecutorEventDraft): void => {
    const at = deps.now?.() ?? Date.now()
    deps.onEvent?.(stampEvent(draft, at, deps.telemetry.elapsedAt(at)))
  }
  const archived = (): void => { emit(stopArchivedEvent(identity)) }
  if (archivingThisTurn.delete(deps.sessionId)) archived()
  else {
    cancelledThisTurn.set(deps.sessionId, archived)
    untilTurnEnds(() => { if (cancelledThisTurn.get(deps.sessionId) === archived) cancelledThisTurn.delete(deps.sessionId) })
  }
  void deps.executor.stop().catch(error => {
    const reason = toRejection(error).message
    deps.log?.(`[orkest] executor agent ${agentId}: 停止失败 ${reason}`)
    emit(stopFailedEvent(reason, identity))
  })
}
