/**
 * 接管后按锚点轮次结算（T019 / IR-005 reprobe；design §5「接管」）。启动对账与运行时「重新探测」共用。
 *
 * - `takeover` 失败 → 不可达：非终态执行置 `unknown`（不是 failed），Dispatch 保持 submitted，出口留给用户。
 * - 接管成功但日志读不出 → 同样置 `unknown`、结论 `log_unreadable`：读不出不等于没有锚点，不据此判 interrupted。
 * - 成功 → 只读日志，按 `rpcId` 锚点找本次那一轮：正常结束 → completed（顺带算 answer_digest）；错误结束 →
 *   failed(原码)；用户停止 → stopped；被补闭合或没有 turn/end → interrupted，但该执行有 stop operation 时
 *   按 stopped 结算（主动停止的意图优先于重启造成的中断）。
 * - Dispatch 仍是 submitted 才按终态映射表结算；已被放弃（failed(unreachable)）的只更新 ExecutionRef。
 */
import { ExecutorServiceError, isFailureClass } from '@qiaozhi/orkest-contracts'
import type { FailureClass } from '@qiaozhi/orkest-contracts'
import {
  bodyDigestOf, contextProvenanceOf, isStopRequested, settlementOf, stopOperationIdOf, TERMINAL_OBSERVED_STATES, transitionDispatch, transitionExecution,
} from '@qiaozhi/orkest-core-domain'
import type { ExecutionEvent, ExecutionRef, ObservedState } from '@qiaozhi/orkest-core-domain'

import { locateAnchorTurn } from './answer.ts'
import type { AnchorTurn } from './answer.ts'
import type { DispatchDeps } from './dispatch-types.ts'

export function isTerminal(state: ObservedState): boolean {
  return (TERMINAL_OBSERVED_STATES as readonly ObservedState[]).includes(state)
}

/**
 * F037：读会话日志的三态。只有 `absent`（上游明确说会话不存在）与 `events` 是可判定的；其余一律 `unreadable`——
 * 包括没有读取器。识别「不存在」按错误名（上游 dsh-session-persistence 的 `SessionPersistenceNotFoundError`），
 * 不用 instanceof：跨模块副本的类身份不可靠（静默失效清单 #21 同类）；上游改名由 executor-shared 的契约测试当场发现。
 */
export type LogReadResult =
  | { readonly kind: 'events'; readonly events: readonly unknown[] }
  | { readonly kind: 'absent' }
  | { readonly kind: 'unreadable'; readonly reason: string }

const SESSION_NOT_FOUND = 'SessionPersistenceNotFoundError'

export async function readLogResult(deps: DispatchDeps, sessionId: string): Promise<LogReadResult> {
  if (deps.readSessionEvents === undefined) return { kind: 'unreadable', reason: 'no_reader' }
  try {
    return { kind: 'events', events: await deps.readSessionEvents(sessionId) }
  } catch (error: unknown) {
    if (error instanceof Error && error.name === SESSION_NOT_FOUND) return { kind: 'absent' }
    return { kind: 'unreadable', reason: error instanceof Error ? `${error.name}: ${error.message}` : String(error) }
  }
}

/** 只要事件、不区分缺失原因的调用方（执行恢复、缺口重建）：可判定的事件之外一律 undefined——它们把它当「读不出」（CODE-002）。 */
export async function readLog(deps: DispatchDeps, sessionId: string): Promise<readonly unknown[] | undefined> {
  const result = await readLogResult(deps, sessionId)
  return result.kind === 'events' ? result.events : undefined
}

function stopRequested(deps: DispatchDeps, dispatchId: string): boolean {
  return isStopRequested(deps.operations.get(stopOperationIdOf(dispatchId))?.state)
}

function stepFor(exec: ExecutionRef, turn: AnchorTurn, stopped: boolean): { event: ExecutionEvent; failure?: FailureClass } {
  const failure: FailureClass = turn.errorCode !== undefined && isFailureClass(turn.errorCode) ? turn.errorCode : 'protocol'
  if (exec.observed_state === 'unknown') {
    const anchorTurn = turn.end === 'completed' ? 'ended' : turn.end === 'error' ? 'failed' : turn.end === 'stopped' ? 'stopped' : 'closed_or_missing'
    return { event: { type: 'reprobe', result: { reachable: true, anchorTurn, stopRequested: stopped } }, ...(anchorTurn === 'failed' ? { failure } : {}) }
  }
  switch (turn.end) {
    case 'completed': return { event: { type: 'turn_completed' } }
    case 'error': return { event: { type: 'turn_failed' }, failure }
    case 'stopped': return { event: { type: 'turn_stopped' } }
    default: return { event: { type: 'turn_interrupted', stopRequested: stopped } }
  }
}

/** 把一个执行结算到终态，并按终态映射表结算仍为 submitted 的 Dispatch；pending 的 stop operation 一并结算。 */
export async function settleExecution(
  deps: DispatchDeps, exec: ExecutionRef, next: ObservedState, failure: FailureClass | undefined, finalText: string, opts: { readonly late?: boolean; readonly failureDetail?: string } = {},
): Promise<void> {
  const { store, operations, now } = deps
  const at = now()
  await store.put('executions', {
    ...exec, observed_state: next, last_observed_at: at,
    ...(isTerminal(next) ? { ended_at: at, context_provenance: contextProvenanceOf(exec.executor_id) } : {}),
    ...(next === 'completed' ? { answer_digest: bodyDigestOf(finalText) } : {}),
  })
  if (!isTerminal(next)) return
  // F015：执行终态的唯一出口（重启接管 / 对账 / 重新探测为补拍，late）。
  deps.workspaceSnapshots?.onExecutionTerminal(exec, opts)
  const stopOp = operations.get(stopOperationIdOf(exec.dispatch_id))
  if (stopOp?.state === 'pending') await operations.settle(stopOp.operation_id, next, at)
  const d = store.get('dispatches', exec.dispatch_id)
  const settlement = settlementOf(next, failure)
  if (d === undefined || settlement === null) return
  const settled = transitionDispatch(d, { type: 'execution_settled', settlement })
  if (!settled.ok) return
  const ended = { ...d, ...settled.next, settled_at: at, ...(opts.failureDetail === undefined ? {} : { failure_detail: opts.failureDetail }) }
  await store.put('dispatches', ended)
  deps.hooks?.terminal(ended)
}

/**
 * 接管一个非终态（含 unknown）执行的会话并按锚点轮次结算。
 * @returns 结论（写进对账汇总）。
 */
export async function recoverExecution(deps: DispatchDeps, exec: ExecutionRef): Promise<string> {
  try {
    await deps.executors.takeover(exec.executor_session_id)
  } catch (error: unknown) {
    // F008 FR-007：执行器不支持跨进程续接（`unsupported`·`resume`）→ 不接管、不置 unknown，直接只读日志按锚点结算（下方同一路径）；
    // 只认结构化字段，不解析 message。其它接管失败照旧置 unknown。
    if (!isResumeUnsupported(error)) return markUnreachable(deps, exec)
  }
  const events = await readLog(deps, exec.executor_session_id)
  if (events === undefined) {
    // 读不出 ≠ 没有锚点：不结算、不伪造终态，留给重新探测（CODE-002）。
    if (exec.observed_state !== 'unknown') {
      const moved = transitionExecution(exec.observed_state, { type: 'unreachable' })
      if (moved.ok) await deps.store.put('executions', { ...exec, observed_state: moved.next, last_observed_at: deps.now() })
    }
    return 'log_unreadable'
  }
  const turn: AnchorTurn = locateAnchorTurn(events, exec.execution_id)
  const step = stepFor(exec, turn, stopRequested(deps, exec.dispatch_id))
  const moved = transitionExecution(exec.observed_state, step.event)
  if (!moved.ok) return exec.observed_state
  await settleExecution(deps, exec, moved.next, step.failure, turn.finalText, { late: true, ...(turn.errorDetail === undefined ? {} : { failureDetail: turn.errorDetail }) })
  return moved.next
}

/** 接管被拒的原因是「执行器不支持跨进程续接」（`registry.takeover` 的能力闸，F008 FR-007）。 */
export function isResumeUnsupported(error: unknown): boolean {
  return error instanceof ExecutorServiceError && error.code === 'unsupported' && (error.details as { capability?: unknown } | undefined)?.capability === 'resume'
}

/** 接管失败（非能力闸）：执行置 unknown（已是 unknown 不动），留给重新探测。 */
async function markUnreachable(deps: DispatchDeps, exec: ExecutionRef): Promise<string> {
  if (exec.observed_state !== 'unknown') {
    const moved = transitionExecution(exec.observed_state, { type: 'unreachable' })
    if (moved.ok) await deps.store.put('executions', { ...exec, observed_state: moved.next, last_observed_at: deps.now() })
  }
  return 'unknown'
}

/**
 * 事件流出现 `orkest/replay-gap` 时的缺省重建（CODE-012）：不接管（会话仍由本进程驱动），只读日志按锚点找本次那一轮——
 * 已结束（completed / error / stopped）→ 按终态结算；还没结束 → 不动（会话仍在跑，后续事件会继续到，不能判中断）；
 * 日志读不出 → 记一行错误，不下结论。与重启路径共用锚点判定与结算函数。
 */
export async function rebuildFromLog(deps: DispatchDeps, executionId: string): Promise<void> {
  const exec = deps.store.get('executions', executionId)
  if (exec === undefined || isTerminal(exec.observed_state)) return
  const events = await readLog(deps, exec.executor_session_id)
  if (events === undefined) {
    console.error(`[orkest] 事件流缺口后读不出会话日志（${exec.executor_session_id}），执行 ${executionId} 保持当前观测`)
    return
  }
  const turn = locateAnchorTurn(events, executionId)
  const step = turn.end === 'completed' ? { event: { type: 'turn_completed' } as const }
    : turn.end === 'stopped' ? { event: { type: 'turn_stopped' } as const }
    : turn.end === 'error' ? { event: { type: 'turn_failed' } as const, failure: (turn.errorCode !== undefined && isFailureClass(turn.errorCode) ? turn.errorCode : 'protocol') as FailureClass }
    : undefined
  if (step === undefined) return
  const moved = transitionExecution(exec.observed_state, step.event)
  if (!moved.ok) return
  await settleExecution(deps, exec, moved.next, 'failure' in step ? step.failure : undefined, turn.finalText)
}
