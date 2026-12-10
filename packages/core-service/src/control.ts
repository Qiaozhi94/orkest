/**
 * 在飞执行的控制路径：停止（T018；spec FR-007；design §5「停止」）。
 *
 * - 先写 stop operation（pending）再调 F002 stop：「点了停止后进程重启」时对账能把它识别为主动停止。
 *   收到终态事件时由执行绑定以实际终态结算它（通常是 stopped；轮次先自然结束则是 completed）。
 * - 能力位 `stop` 不为 true → 拒绝并写明「<执行器> 不支持停止」——层二·执行器不支持，不是「后续版本开放」。
 * - 状态转移天然幂等：不在可停止状态（启动窗口内、已结算）返回当前状态；已请求过停止不再重复作用于执行器。
 */
import { ExecutorServiceError } from '@qiaozhi/orkest-contracts'
import { TERMINAL_OBSERVED_STATES, approvalOperationIdOf, stopOperationIdOf, transitionDispatch } from '@qiaozhi/orkest-core-domain'
import type { ApprovalBasis, Dispatch, ExecutionRef, ObservedState, Operation } from '@qiaozhi/orkest-core-domain'

import { applyActionEffects, invalidActionOf } from './approval-effects.ts'
import type { ApprovalLedger, PendingApproval } from './approval-ledger.ts'
import type { AnswerApprovalInput } from './approval-types.ts'
import type { ApprovalAnswer, DispatchDeps, Rejection } from './dispatch-types.ts'
import type { SerialQueue } from './queue.ts'
import { controlUnavailableReason, latestExecutionOf } from './queries.ts'
import { reject } from './rejection.ts'

function isTerminal(state: ObservedState): boolean {
  return (TERMINAL_OBSERVED_STATES as readonly ObservedState[]).includes(state)
}

type StopPlan = { readonly dispatch: Dispatch; readonly execution: ExecutionRef; readonly opId: string }

/** F011-CODE-005：pending 的停止操作距上次发出超过它才补发（毫秒）。 */
export const STOP_RESEND_MS = 10_000

export async function stopDispatch(deps: DispatchDeps, queue: SerialQueue, dispatchId: string): Promise<Dispatch | Rejection> {
  const { store, operations, now, executors } = deps
  const plan: StopPlan | Dispatch | Rejection = await queue.run(async () => {
    const d = store.get('dispatches', dispatchId)
    if (d === undefined) return reject('dispatch_not_found', `派工不存在：${dispatchId}`)
    if (d.state !== 'submitted') return d
    const e = latestExecutionOf(deps, dispatchId)
    if (e === undefined) return reject('execution_unknown', '执行引用缺失：请先重新探测')
    if (e.observed_state === 'unknown') return reject('execution_unknown', '执行状态未知：请先重新探测或放弃这次执行')
    if (isTerminal(e.observed_state)) return d
    const unavailable = await controlUnavailableReason(deps, e)
    if (unavailable !== undefined) return reject('executor_unavailable', unavailable)
    if (await executors.capability(e.executor_id, 'stop') !== true) {
      return reject('capability_unsupported', `${e.executor_id} 不支持停止：轮次只能跑到自然结束`)
    }
    const opId = stopOperationIdOf(dispatchId)
    const existing = operations.get(opId)
    if (existing?.state === 'pending') {
      // F011-CODE-005：停止请求可能已丢（begin 落盘后崩溃、或 CLI 没收到）——执行仍在跑、距上次发出超过补发间隔就按原操作补发一次；
      // 刚发出的不重复发（同一时刻的重复停止交给执行器的幂等语义也行，但不必要）。补发时刻记在 operation 的 intent 里。
      const intent = existing.intent !== null && typeof existing.intent === 'object' ? existing.intent as { readonly sent_at?: string } : {}
      const last = Date.parse(intent.sent_at ?? existing.created_at)
      if (!Number.isNaN(last) && Date.parse(now()) - last < STOP_RESEND_MS) return d
      await operations.advance(opId, 'resent', { sent_at: now() })
      return { dispatch: d, execution: e, opId }
    }
    if (existing?.state === 'failed') return reject('stop_rejected', `${e.executor_id} 拒绝了停止：${existing.outcome ?? '原因未知'}`)
    await operations.begin({ operation_id: opId, kind: 'stop', dispatch_id: dispatchId, execution_id: e.execution_id, intent: { session_id: e.executor_session_id, sent_at: now() } }, now())
    return { dispatch: d, execution: e, opId }
  })
  if (!('opId' in plan)) return plan
  try {
    await executors.stop({ sessionId: plan.execution.executor_session_id })
  } catch (error) {
    // 补发撞上执行刚好结束（执行器报「不在运行」之类）：执行已终态就不算停止失败，返回当前派工（F011-CODE-005）。
    const after = store.get('dispatches', dispatchId)
    const exec = store.get('executions', plan.execution.execution_id)
    if ((after !== undefined && after.state !== 'submitted') || (exec !== undefined && isTerminal(exec.observed_state))) return after ?? plan.dispatch
    const code = error instanceof ExecutorServiceError ? error.code : 'protocol'
    await queue.run(() => operations.fail(plan.opId, code, now()))
    return reject('stop_rejected', `${plan.execution.executor_id} 拒绝了停止：${error instanceof Error ? error.message : String(error)}`)
  }
  return store.get('dispatches', dispatchId) ?? plan.dispatch
}

/**
 * 放弃一次 `unknown` 的执行（spec §5 终态映射表）：Dispatch → failed(unreachable)，成员随即不再在飞；
 * ExecutionRef 保持 `unknown`——观测缓存不伪造结论，之后重新探测只更新它、不改已终结的 Dispatch。
 * 不是 unknown 的执行返回当前状态（IR-005）。
 */
export async function abandonExecution(deps: DispatchDeps, queue: SerialQueue, executionId: string): Promise<Dispatch | Rejection> {
  return queue.run(async () => {
    const e = deps.store.get('executions', executionId)
    const d = e === undefined ? undefined : deps.store.get('dispatches', e.dispatch_id)
    if (e === undefined || d === undefined) return reject('dispatch_not_found', `执行不存在：${executionId}`)
    const next = transitionDispatch(d, { type: 'abandon', observed: e.observed_state })
    if (!next.ok) return d
    const abandoned: Dispatch = { ...d, ...next.next, settled_at: deps.now() }
    await deps.store.put('dispatches', abandoned)
    // F015：放弃 = 执行不会再有结论，补拍后快照（late）、结算交付件（design §5）。
    deps.workspaceSnapshots?.onExecutionTerminal(e, { late: true })
    deps.hooks?.terminal(abandoned)
    return abandoned
  })
}

/**
 * F033 `FR-018`（D-024）：用户确认已知悉一次失败——只追加 `failure_acknowledged_at`，状态与失败码不改写；重复确认幂等（保留第一次的时间）。
 * 单条记录一次写入、不经 intent：崩溃前没落盘就等于没确认，用户再点一次即可。
 */
export async function acknowledgeFailure(deps: DispatchDeps, queue: SerialQueue, dispatchId: string): Promise<Dispatch | Rejection> {
  return queue.run(async () => {
    const d = deps.store.get('dispatches', dispatchId)
    if (d === undefined) return reject('dispatch_not_found', `派工不存在：${dispatchId}`)
    if (d.state !== 'failed') return reject('not_failed', '这次派工没有失败，不需要确认')
    if (d.failure_acknowledged_at !== undefined) return d
    const acked: Dispatch = { ...d, failure_acknowledged_at: deps.now() }
    await deps.store.put('dispatches', acked)
    return acked
  })
}

/** 已有的审批 operation → 重复应答的返回值（第一次的决定；回送失败则仍是那次失败）。 */
export function repeatedAnswer(op: Operation, executorId: string): ApprovalAnswer | Rejection {
  if (op.state === 'failed') return reject('approval_rejected', `${executorId} 未接受这次审批应答：${op.outcome ?? '原因未知'}`)
  const decision = op.state === 'settled' ? op.outcome : (op.intent as { decision?: string } | undefined)?.decision
  return { ok: true, operationId: op.operation_id, decision: decision === 'deny' ? 'deny' : 'allow', repeated: true }
}

/** 队列内原语的入参：依据由调用方给出（人工 / 规则 / 派工授权 / 自动档 / 批量）。 */
export interface AnswerInQueueInput extends AnswerApprovalInput {
  /** 缺省 = 人工（带上这张卡的来问原因）。 */
  readonly basis?: ApprovalBasis
  /** 批量：快照里绑定的会话；与待答项不一致即拒（同一执行、同一会话）。 */
  readonly expectSessionId?: string
}

/** 人工应答的依据：带上卡当初来问的原因（红线 / 规则未命中 / 摘要缺失）。 */
function manualBasis(pending: PendingApproval): ApprovalBasis {
  const ask = pending.ask
  return { kind: 'manual', ...(ask === undefined ? {} : { ask_reason: ask.reason }), ...(ask?.red_line_id === undefined ? {} : { red_line_id: ask.red_line_id }) }
}

/**
 * F018 T021 — 审批应答的**队列内原语**（design §5.2 / §5.6）：只能在 `SerialQueue` 任务内调用，自己不入队——
 * 事件绑定在处理审批事件的同一任务里直接调它（自动应答），队列外入口只做 `queue.run(() => 本函数)`，不形成等待环。
 *
 * 固定写序：① 查重（已有 operation → 返回第一次的结果，**不执行本次任何动作**）→ ② 校验待答（执行器可驱动、支持审批转交、
 * 请求在待答账本里且属于给定的执行与会话、动作合法）→ ③ 副作用（记住 / 授权 / 升档，与回送成败无关）→ ④ `operations.begin`
 * （intent 带决定、调用 id、摘要、依据与动作快照）→ ⑤ `executors.approve` → ⑥ 结算并移出账本。
 *
 * 幂等键 = (execution_id, requestId)：原生 requestId 只在单个 CLI 进程内唯一，execution_id 跨进程唯一（T035）。
 */
export async function answerApprovalInQueue(deps: DispatchDeps, ledger: ApprovalLedger, input: AnswerInQueueInput): Promise<ApprovalAnswer | Rejection> {
  const { store, operations, now, executors } = deps
  const e = typeof input.executionId === 'string' ? store.get('executions', input.executionId) : undefined
  if (e === undefined) return reject('execution_unknown', `执行不存在：${String(input.executionId)}`)
  const opId = approvalOperationIdOf(e.execution_id, String(input.requestId))
  const existing = operations.get(opId)
  if (existing !== undefined) return repeatedAnswer(existing, e.executor_id)
  const unavailable = await controlUnavailableReason(deps, e)
  if (unavailable !== undefined) return reject('executor_unavailable', unavailable)
  if (await executors.capability(e.executor_id, 'approvals') !== true) return reject('capability_unsupported', `${e.executor_id} 不支持审批转交`)
  if (isTerminal(e.observed_state)) ledger.clear(e.execution_id)
  const pending = ledger.get(e.execution_id, input.requestId)
  if (pending === undefined || pending.sessionId !== e.executor_session_id) return reject('approval_not_pending', '该请求已过期或已被应答：这次执行没有这条待应答的审批')
  if (input.expectSessionId !== undefined && input.expectSessionId !== pending.sessionId) return reject('approval_not_pending', '该请求所属的会话已变化：不按旧清单应答')
  const invalid = invalidActionOf(deps, e, pending, input.decision, input.action)
  if (invalid !== undefined) return reject('invalid_input', invalid)
  const { decision } = input
  const action = await applyActionEffects(deps, e, input.action, opId)
  const subject = pending.subject
  await operations.begin({
    operation_id: opId, kind: 'approval', dispatch_id: e.dispatch_id, execution_id: e.execution_id,
    intent: {
      request_id: input.requestId, decision, session_id: pending.sessionId, basis: input.basis ?? manualBasis(pending),
      ...(subject?.call_id === undefined ? {} : { call_id: subject.call_id }), ...(subject === undefined ? {} : { subject }),
      ...(action === undefined ? {} : { action }),
    },
  }, now())
  try {
    await executors.approve({ requestId: input.requestId, sessionId: pending.sessionId, decision, scope: 'once' })
  } catch (error) {
    await operations.fail(opId, error instanceof ExecutorServiceError ? error.code : 'protocol', now())
    const kept = action === undefined ? '' : '（规则 / 升档已生效，本次应答未送达）'
    return reject('approval_rejected', `${e.executor_id} 未接受这次审批应答${kept}：${error instanceof Error ? error.message : String(error)}`)
  }
  await operations.settle(opId, decision, now())
  ledger.remove(e.execution_id, input.requestId)
  return { ok: true, operationId: opId, decision, repeated: false, ...(action?.rule_ids === undefined ? {} : { ruleIds: action.rule_ids }) }
}

/**
 * Room 内审批应答的队列外入口（T035；F018 FR-005）：目标执行由调用方显式给出；整段进串行队列，连点 / 两端同时点 /
 * 与自动应答竞争都只回送一次（先 begin 的生效，后到的查到 operation 返回 repeated）。
 */
export async function answerApproval(deps: DispatchDeps, queue: SerialQueue, ledger: ApprovalLedger, input: AnswerApprovalInput): Promise<ApprovalAnswer | Rejection> {
  return queue.run(() => answerApprovalInQueue(deps, ledger, input))
}
