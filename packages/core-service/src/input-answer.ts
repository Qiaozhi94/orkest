/**
 * F008 FR-006 / IR-004 / spec §5「判据来源」——对 agent 提问的作答（Core 侧）。
 *
 * - **待作答账本**（与 F018 审批待答账本同形，`approval-ledger.ts`）：按 `execution_id` 记可应答的 `input_request`（`answerable !== false`），
 *   作答回传或执行结束时移除；进程内状态，不跨重启（重启作废旧提问，同审批）。观测态由两本账派生：审批非空 → `waiting_approval`；
 *   否则作答非空 → `waiting_input`；都空才回 `running`（`binding.ts` 的 `transitionFor`）。执行器状态事件只作触发信号。
 * - **作答入口** `answerInput`：与 `answerApproval` 同形——执行器可驱动、执行在 `waiting_input`、请求在账本里且属于该执行的会话；
 *   幂等键 = (execution_id, requestId)（operation kind `input_answer`），重复提交返回第一次的结论、不再回送；执行器不支持作答 → `capability_unsupported`。
 *   固定写序：查重 → 校验 → `operations.begin`（intent 带动作与答案）→ `executors.answerInput` → 结算并移出账本。
 * - F044 IR-001：登记时一并在**内存**里留下题面（`prompt` / `questions` / `origin`，不落盘）与所属派工，供收件箱按 `dispatchId` 附上；
 *   每次实际增删都发 `onChange`（账本不经存储，`core.changes()` 看不到）。
 */
import { ExecutorServiceError } from '@qiaozhi/orkest-contracts'
import type { ExecutorEvent, InputAnswer, InputQuestion } from '@qiaozhi/orkest-contracts'
import { TERMINAL_OBSERVED_STATES, inputAnswerOperationIdOf } from '@qiaozhi/orkest-core-domain'
import type { ExecutionRef, ObservedState, Operation } from '@qiaozhi/orkest-core-domain'

import { ChangeSignal } from './change-stream.ts'
import type { DispatchDeps, Rejection } from './dispatch-types.ts'
import type { SerialQueue } from './queue.ts'
import { controlUnavailableReason } from './queries.ts'
import { reject } from './rejection.ts'

export interface PendingInput {
  readonly executionId: string
  readonly sessionId: string
  readonly requestId: string
  readonly receivedAt: string
  /** 这次请求的题目 id（`input_request.questions`）；提交前逐题校验，与适配器的回送校验对齐（F008-CODE-009）。 */
  readonly questionIds?: readonly string[]
  /** F044 IR-001：所属派工（收件箱按它归入）与题面（只在内存）。 */
  readonly dispatchId?: string
  readonly prompt?: string
  readonly questions?: readonly InputQuestion[]
  readonly origin?: string
}

type InputRequestEvent = Extract<ExecutorEvent, { kind: 'input_request' }>

/** 一条可应答提问 → 待作答项（`binding.ts` 登记用）。 */
export function pendingInputOf(exec: ExecutionRef, event: InputRequestEvent, receivedAt: string): PendingInput {
  return {
    executionId: exec.execution_id, sessionId: exec.executor_session_id, requestId: event.requestId, receivedAt, dispatchId: exec.dispatch_id, prompt: event.prompt,
    ...(event.questions === undefined ? {} : { questionIds: event.questions.map(q => q.id), questions: event.questions }), ...(event.origin === undefined ? {} : { origin: event.origin }),
  }
}

/** 待作答账本。 */
export class InputLedger {
  private readonly byExecution = new Map<string, Map<string, PendingInput>>()
  private readonly changes = new ChangeSignal()

  /** F044 IR-001：账本变化（登记、移除、作废）时通知；返回退订函数。 */
  onChange(listener: () => void): () => void {
    return this.changes.subscribe(listener)
  }

  /** 登记（事件重投不改写先到的那条）。 */
  add(item: PendingInput): void {
    let pending = this.byExecution.get(item.executionId)
    if (pending === undefined) { pending = new Map(); this.byExecution.set(item.executionId, pending) }
    if (pending.has(item.requestId)) return
    pending.set(item.requestId, item)
    this.changes.notify()
  }

  get(executionId: string, requestId: string): PendingInput | undefined {
    return this.byExecution.get(executionId)?.get(requestId)
  }

  remove(executionId: string, requestId: string): void {
    const pending = this.byExecution.get(executionId)
    if (pending === undefined || !pending.delete(requestId)) return
    if (pending.size === 0) this.byExecution.delete(executionId)
    this.changes.notify()
  }

  /** 执行结束：它的待作答项随之作废。 */
  clear(executionId: string): void {
    if (this.byExecution.delete(executionId)) this.changes.notify()
  }

  /** 该执行的待作答项数（`waiting_input` 的派生依据）。 */
  size(executionId: string): number {
    return this.byExecution.get(executionId)?.size ?? 0
  }

  /** 全部待作答项，按登记先后（F044 收件箱）。 */
  list(): PendingInput[] {
    return [...this.byExecution.values()].flatMap(m => [...m.values()]).sort((a, b) => (a.receivedAt < b.receivedAt ? -1 : a.receivedAt > b.receivedAt ? 1 : 0))
  }
}

/** Room 的作答入参：目标执行由调用方显式给出（同 `AnswerApprovalInput`）。 */
export interface AnswerInputInput {
  readonly executionId: string
  readonly requestId: string
  readonly action: 'accept' | 'decline'
  /** 每题答案，键是题目 id（= 问题原文）；单选 / 自由文本为字符串，多选为字符串数组。`decline` 不带。 */
  readonly answers?: Readonly<Record<string, string | readonly string[]>>
}

/** 作答结果：`repeated` = 重复提交，返回第一次的动作，本次未回送。 */
export interface InputAnswerResult {
  readonly ok: true
  readonly operationId: string
  readonly action: 'accept' | 'decline'
  readonly repeated: boolean
}

function repeatedInputAnswer(op: Operation, executorId: string): InputAnswerResult | Rejection {
  if (op.state === 'failed') return reject('input_rejected', `${executorId} 未接受这次作答：${op.outcome ?? '原因未知'}`)
  const action = op.state === 'settled' ? op.outcome : (op.intent as { action?: string } | undefined)?.action
  return { ok: true, operationId: op.operation_id, action: action === 'decline' ? 'decline' : 'accept', repeated: true }
}

function invalidAnswer(input: AnswerInputInput, questionIds: readonly string[] | undefined): string | undefined {
  if (input.action !== 'accept' && input.action !== 'decline') return '作答动作只能是 accept 或 decline'
  if (input.action === 'decline') return undefined
  const answers = input.answers
  if (answers === undefined || Object.keys(answers).length === 0) return '提交作答需要每题的答案；不想回答请选择跳过'
  for (const [k, v] of Object.entries(answers)) {
    if (typeof v === 'string') continue
    if (!Array.isArray(v) || !v.every(x => typeof x === 'string')) return `题目「${k}」的答案格式不对：单选 / 自由文本为字符串，多选为字符串数组`
  }
  // F008-CODE-009：逐题校验在 begin 之前——执行器拒收会把 operation 记成 failed，同一提问此后再提交 / 跳过都只拿到旧的拒绝，该轮挂到超时。
  for (const id of questionIds ?? []) {
    const v = answers[id]
    if (v === undefined || (typeof v === 'string' ? v.trim().length === 0 : v.length === 0)) return `题目「${id}」还没有答案：全部作答后才能提交，或选择跳过这次提问`
  }
  return undefined
}

/** 队列内原语（只能在 `SerialQueue` 任务内调用）。 */
export async function answerInputInQueue(deps: DispatchDeps, ledger: InputLedger, input: AnswerInputInput): Promise<InputAnswerResult | Rejection> {
  const { store, operations, now, executors } = deps
  const e = typeof input.executionId === 'string' ? store.get('executions', input.executionId) : undefined
  if (e === undefined) return reject('execution_unknown', `执行不存在：${String(input.executionId)}`)
  const opId = inputAnswerOperationIdOf(e.execution_id, String(input.requestId))
  const existing = operations.get(opId)
  if (existing !== undefined) return repeatedInputAnswer(existing, e.executor_id)
  const unavailable = await controlUnavailableReason(deps, e)
  if (unavailable !== undefined) return reject('executor_unavailable', unavailable)
  if (executors.answerInput === undefined) return reject('capability_unsupported', '执行器服务不支持回答提问')
  if ((TERMINAL_OBSERVED_STATES as readonly ObservedState[]).includes(e.observed_state)) ledger.clear(e.execution_id)
  const pending = ledger.get(e.execution_id, input.requestId)
  if (pending === undefined || pending.sessionId !== e.executor_session_id) return reject('input_not_pending', '该提问已过期或已被回答：这次执行没有这条待作答的提问')
  if (e.observed_state === 'waiting_approval') return reject('input_not_pending', '这次执行还有待应答的审批：先处理审批，再回答提问')
  if (e.observed_state !== 'waiting_input') return reject('input_not_pending', `执行当前不在等待作答（${e.observed_state}）`)
  const invalid = invalidAnswer(input, pending.questionIds)
  if (invalid !== undefined) return reject('invalid_input', invalid)
  const answer: InputAnswer = { requestId: input.requestId, sessionId: pending.sessionId, action: input.action, ...(input.action === 'accept' && input.answers !== undefined ? { answers: input.answers } : {}) }
  await operations.begin({
    operation_id: opId, kind: 'input_answer', dispatch_id: e.dispatch_id, execution_id: e.execution_id,
    intent: { request_id: input.requestId, action: input.action, session_id: pending.sessionId, ...(answer.answers === undefined ? {} : { answers: answer.answers }) },
  }, now())
  try {
    await executors.answerInput(answer)
  } catch (error) {
    const code = error instanceof ExecutorServiceError ? error.code : 'protocol'
    await operations.fail(opId, code, now())
    if (code === 'unsupported') return reject('capability_unsupported', `${e.executor_id} 不支持回答提问：${error instanceof Error ? error.message : String(error)}`)
    return reject('input_rejected', `${e.executor_id} 未接受这次作答：${error instanceof Error ? error.message : String(error)}`)
  }
  await operations.settle(opId, input.action, now())
  ledger.remove(e.execution_id, input.requestId)
  return { ok: true, operationId: opId, action: input.action, repeated: false }
}

/** 队列外入口：整段进串行队列，连点 / 两端同时点只回送一次（后到的查到 operation 返回 repeated）。 */
export function answerInput(deps: DispatchDeps, queue: SerialQueue, ledger: InputLedger, input: AnswerInputInput): Promise<InputAnswerResult | Rejection> {
  return queue.run(() => answerInputInQueue(deps, ledger, input))
}
