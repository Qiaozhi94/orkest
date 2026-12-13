/**
 * T017 — 执行绑定：订阅 F002 统一事件流 → 更新 ExecutionRef → 按终态映射表结算 Dispatch
 * （spec FR-005 / DR-006 / DR-009 / TR-002；design §4「订阅 F002 事件流」、§5「执行观测」）。
 *
 * - 每个会话一个订阅；按 `(sessionId, seq)` 去重，断线后带 `afterSeq` 重订阅。游标只在内存：F002 的回放
 *   有界且仅进程内，重启后一律走日志重建 + 接管（T019），不指望回放。
 * - 游标只在事件处理成功后推进：处理抛错时按旧游标重订阅，该事件会重投，而不是被跳过、执行卡在 running。
 *   同一事件连续失败到上限（确定性失败）就跳过它、交给 `rebuild` 从日志重建，避免无限重试。
 * - 事件归属该会话**唯一的非终态**（且 Dispatch 未终结）ExecutionRef。续派时新一轮的事件可能先于 continue 返回、也就先于
 *   ExecutionRef 写入到达：该会话有 `handing_off` 的派工时先缓冲，ExecutionRef 写好后按序回放。
 * - 事件处理进串行队列，与交付的写入严格排序；文本 delta 很密，只在状态变化 / 首响落点 / 距上次观测
 *   满 5 秒时写盘（staleness 阈值是 60 秒，5 秒足够反映存活）。
 * - `answer_digest` 由内存里累积的文本算出，只存指纹、不存正文（DR-005 / DR-009）。
 * - 流里出现 `orkest/replay-gap` 不猜缺口内容，交给 `rebuild` 从 session 日志重建（与重启路径同一函数）。
 * - F018：审批请求进逐请求的待答账本，并在同一队列任务里判定、命中即自动应答（`approval-intake.ts`）；
 *   `waiting_approval` 由「账本非空」派生——Codex 每答一张就发的 `running` 不把仍有待答项的执行改成 `running`；执行结束清空它的待答项。
 */
import { isStopRequestEvent, steerRejectionOf, stopArchiveOf, stopFailureOf } from '@qiaozhi/orkest-contracts'
import type { ExecutorEvent } from '@qiaozhi/orkest-contracts'
import {
  TERMINAL_OBSERVED_STATES, bodyDigestOf, contextProvenanceOf, dispatchStartOperationIdOf, settlementOf, stopOperationIdOf, transitionDispatch, transitionExecution,
} from '@qiaozhi/orkest-core-domain'
import type { ExecutionRef, ObservedState } from '@qiaozhi/orkest-core-domain'

import { intakeApprovalRequest } from './approval-intake.ts'
import { VISIBLE, limitFieldsOf, transitionFor, type Step } from './binding-transition.ts'
import { annotatedExecution } from './execution-annotations.ts'
import type { ApprovalLedger } from './approval-ledger.ts'
import { InputLedger, pendingInputOf } from './input-answer.ts'
import { isWorkToolCall } from './answer.ts'
import type { DispatchDeps } from './dispatch-types.ts'
import type { SerialQueue } from './queue.ts'

const OBSERVE_WRITE_INTERVAL_MS = 5000
/** 同一事件最多处理几次；到上限仍失败视为确定性失败，不再重投。 */
const MAX_EVENT_ATTEMPTS = 3

interface SessionTap {
  lastSeq?: number
  /** 交付窗口里缓冲的事件，带它们到达时正在交付的操作：只回放给那次交付自己的执行（F014-CODE-024）。 */
  readonly buffer: { readonly event: ExecutorEvent; readonly operationId: string }[]
  /** 最近一次处理失败的事件与连续失败次数。 */
  failure?: { readonly seq: number; readonly count: number }
}

function isTerminal(state: ObservedState): boolean {
  return (TERMINAL_OBSERVED_STATES as readonly ObservedState[]).includes(state)
}

/** 事件处理完（或已放弃）后推进游标并清掉失败计数。 */
function advance(tap: SessionTap, event: ExecutorEvent): void {
  if (event.seq === undefined) return
  tap.lastSeq = event.seq
  tap.failure = undefined
}

export class ExecutionBinding {
  private readonly deps: DispatchDeps
  private readonly queue: SerialQueue
  /** F018：逐请求的待答账本（与审批应答原语共用同一份）。 */
  private readonly ledger: ApprovalLedger
  private readonly taps = new Map<string, SessionTap>()
  private readonly answers = new Map<string, string>()
  /**
   * F035 FR-007：被 dsh 归档下达的停止请求（executionId → 请求号集合）。执行器层在发布时点归因（`orkest/stop-archived`），这里按事件流
   * 顺序簿记；停止被拒只撤销同一身份（F035-CODE-003 / 006 / 007）。结算成 stopped 时集合非空即写 stop_cause，任何终态都清掉。
   */
  private readonly archiveStops = new Map<string, Set<string>>()
  private closed = false

  /** F008：待作答账本（与作答入口共用同一份；`waiting_input` 的派生依据，spec §5）。 */
  private readonly inputs: InputLedger

  constructor(deps: DispatchDeps, queue: SerialQueue, ledger: ApprovalLedger, inputs: InputLedger = new InputLedger()) {
    this.deps = deps
    this.queue = queue
    this.ledger = ledger
    this.inputs = inputs
  }

  /** 交付完成（ExecutionRef 已写）后调用：确保该会话有订阅，并回放交付期间缓冲的事件。 */
  attach(execution: ExecutionRef): void {
    const sessionId = execution.executor_session_id
    if (!this.taps.has(sessionId)) {
      this.taps.set(sessionId, { buffer: [] })
      void this.consume(sessionId)
    }
    // 回放失败的事件留在缓冲里，下一条事件到达时再回放；这里只记录，不让拒绝悬空。
    this.queue.run(async () => { await this.drain(sessionId) })
      .catch((error: unknown) => { console.error(`[orkest] 回放缓冲事件失败（${sessionId}），留待下一条事件时重试`, error) })
  }

  /**
   * 停止请求的簿记（F035-CODE-003 / 006 / 007）：归档下达的请求记进该执行的集合；停止被拒只撤销身份对得上的那一个。
   * @param event - `stop-archived` 或 `stop-failed`。
   */
  private trackStopRequest(event: ExecutorEvent): void {
    const archived = stopArchiveOf(event)
    // 已结束的执行不再簿记（终态时已清；迟到的归因不留残项）。
    const target = archived === undefined ? undefined : this.deps.store.get('executions', archived.executionId)
    if (archived !== undefined && target !== undefined && !isTerminal(target.observed_state)) {
      const requests = this.archiveStops.get(archived.executionId) ?? new Set<string>()
      this.archiveStops.set(archived.executionId, requests.add(archived.requestId))
      process.stdout.write(`[orkest] 执行 ${archived.executionId} 的停止由 dsh 归档下达（${archived.requestId}）\n`)
    }
    const failed = stopFailureOf(event)
    const requests = failed === undefined ? undefined : this.archiveStops.get(failed.executionId)
    if (failed === undefined || requests === undefined) return
    requests.delete(failed.requestId)
    if (requests.size === 0) this.archiveStops.delete(failed.executionId)
  }

  /** 等队列里已排上的事件处理完。 */
  async idle(): Promise<void> {
    await this.queue.run(async () => undefined)
  }

  close(): void {
    this.closed = true
    this.archiveStops.clear()
  }

  private async consume(sessionId: string): Promise<void> {
    const tap = this.taps.get(sessionId)!
    while (!this.closed) {
      try {
        const options = tap.lastSeq === undefined ? undefined : { afterSeq: tap.lastSeq }
        for await (const event of this.deps.executors.events(sessionId, options)) {
          if (this.closed) return
          await this.queue.run(() => this.handle(sessionId, event))
        }
      } catch (error) {
        if (this.closed) return
        console.error(`[orkest] 事件流订阅中断（${sessionId}）`, error)
      }
      if (this.closed) return
      await new Promise(resolve => setTimeout(resolve, this.deps.resubscribeDelayMs ?? 500))
    }
  }

  /**
   * 会话事件归属的执行：非终态、**且它的 Dispatch 仍非终态**（CODE-009）。放弃只终结 Dispatch，ExecutionRef 按规格
   * 保持 unknown；原会话可达时续派到同一会话，会同时存在两个非终态执行——已放弃的那个不再参与事件归属。
   */
  private active(sessionId: string): ExecutionRef | undefined {
    return this.deps.store.list('executions').find(e => e.executor_session_id === sessionId && !isTerminal(e.observed_state) && this.dispatchOpen(e.dispatch_id))
  }

  private dispatchOpen(dispatchId: string): boolean {
    const state = this.deps.store.get('dispatches', dispatchId)?.state
    return state === 'pending_start' || state === 'submitted'
  }

  /** 该会话正在交付的操作 id；没有时为 `undefined`。 */
  private handingOff(sessionId: string): string | undefined {
    return this.deps.operations.listPending('dispatch_start')
      .find(op => op.phase === 'handing_off' && (op.intent as { session_id?: string } | undefined)?.session_id === sessionId)?.operation_id
  }

  private async handle(sessionId: string, event: ExecutorEvent): Promise<void> {
    const tap = this.taps.get(sessionId)
    if (tap === undefined) return
    if (event.seq !== undefined && tap.lastSeq !== undefined && event.seq <= tap.lastSeq) return
    // F014 T013：回收引起的退出不是执行事件——在任何判断之前丢弃（不结算、不进 handing_off 缓冲，F014-DOC-001），只推进游标。
    if (event.kind === 'status' && event.state === 'exited' && event.cause === 'recycled') { advance(tap, event); return }
    const exec = this.active(sessionId)
    if (exec === undefined) {
      const operationId = this.handingOff(sessionId)
      if (operationId !== undefined) tap.buffer.push({ event, operationId })
      advance(tap, event)
      return
    }
    try {
      await this.drain(sessionId)
      await this.applyOnce(this.deps.store.get('executions', exec.execution_id) ?? exec, event)
    } catch (error) {
      if (!await this.giveUp(tap, event, exec, error)) throw error
    }
    advance(tap, event)
  }

  /**
   * 处理失败后决定是否放弃这条事件：没到上限 → 返回 false，由调用方抛出、按旧游标重订阅重投；
   * 到上限 → 丢掉它与缓冲，交给 `rebuild` 从日志重建（与 replay-gap 同一路径），返回 true。
   */
  private async giveUp(tap: SessionTap, event: ExecutorEvent, exec: ExecutionRef, error: unknown): Promise<boolean> {
    // 没有 seq 的事件无法按游标重投，重试也无从谈起。
    if (event.seq === undefined) return false
    const count = tap.failure?.seq === event.seq ? tap.failure.count + 1 : 1
    tap.failure = { seq: event.seq, count }
    if (count < MAX_EVENT_ATTEMPTS) return false
    console.error(`[orkest] 事件 ${exec.executor_session_id}#${event.seq}（${event.kind}）连续 ${count} 次处理失败，跳过并从会话日志重建执行 ${exec.execution_id}`, error)
    tap.buffer.splice(0)
    try {
      await this.deps.rebuild?.(exec.execution_id)
    } catch (rebuildError) {
      console.error(`[orkest] 跳过事件后重建执行 ${exec.execution_id} 失败，保持当前观测（重启对账会接管）`, rebuildError)
    }
    return true
  }

  private async drain(sessionId: string): Promise<void> {
    const tap = this.taps.get(sessionId)
    if (tap === undefined || tap.buffer.length === 0) return
    const exec = this.active(sessionId)
    if (exec === undefined) return
    // 逐条处理成功才出队：中途失败时余下的留在缓冲里，下次回放不丢。
    while (tap.buffer.length > 0) {
      const current = this.deps.store.get('executions', exec.execution_id)
      if (current === undefined || isTerminal(current.observed_state)) { tap.buffer.splice(0); return }
      const next = tap.buffer[0]!
      // 别的交付留下的事件不回放：一次被拒的续派先发 error 再抛拒绝，它的 error 不能落到下一条派工上（F014-CODE-024）。
      if (next.operationId === dispatchStartOperationIdOf(current.dispatch_id)) await this.applyOnce(current, next.event)
      tap.buffer.shift()
    }
  }

  /** `apply` 失败时撤回它对累积文本的改动：事件会重投，否则文本重复累积、answer_digest 失真。 */
  private async applyOnce(exec: ExecutionRef, event: ExecutorEvent): Promise<void> {
    const answer = this.answers.get(exec.execution_id)
    try {
      await this.apply(exec, event)
    } catch (error) {
      if (answer === undefined) this.answers.delete(exec.execution_id)
      else this.answers.set(exec.execution_id, answer)
      throw error
    }
  }

  private async apply(exec: ExecutionRef, event: ExecutorEvent): Promise<void> {
    const { store, now } = this.deps
    // answer_digest 取「最终回答」= 最后一次工作工具调用之后的文本，与从日志重建（T022 / T019）同一口径（BUG-20261006001）。
    if (event.kind === 'text') this.answers.set(exec.execution_id, (this.answers.get(exec.execution_id) ?? '') + event.delta)
    if (event.kind === 'tool_use' && isWorkToolCall(event.name)) this.answers.set(exec.execution_id, '')
    if (event.kind === 'raw' && event.sourceType === 'orkest/replay-gap') {
      await this.deps.rebuild?.(exec.execution_id)
      return
    }
    // F007-CODE-020：引导事后被拒收——把本执行上同文的那条已送达引导标为未送达（最早未标的一条），不结算轮次。
    if (isStopRequestEvent(event)) { this.trackStopRequest(event); return }
    const rejection = steerRejectionOf(event)
    if (rejection !== undefined) {
      const target = store.list('operations')
        .filter(op => op.kind === 'steer' && op.execution_id === exec.execution_id && op.state === 'settled' && op.outcome === 'delivered' && op.delivery_revoked_at === undefined)
        .filter(op => op.message_id !== undefined && store.get('messages', op.message_id)?.body === rejection.text)
        .sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0))[0]
      if (target !== undefined) await this.deps.operations.revokeDelivery(target.operation_id, rejection.reason, now())
      return
    }
    const annotated = annotatedExecution(exec, event)
    if (annotated !== undefined) { await store.put('executions', annotated); return }
    const at = now()
    const firstVisible = VISIBLE.has(event.kind) && exec.first_visible_event_at === undefined
    const raw = await this.stepFor(exec, event)
    // 用户在 Orkest 里点过停止（操作仍 pending）：按用户停止结算，不套归档原因（F035-CODE-003）。
    const archived = this.archiveStops.has(exec.execution_id) && this.deps.operations.get(stopOperationIdOf(exec.dispatch_id))?.state !== 'pending'
    const step = raw !== undefined && archived && raw.event.type === 'turn_stopped' ? { ...raw, event: { type: 'turn_stopped' as const, stop_cause: 'dsh_archive' as const } } : raw
    const moved = step === undefined ? undefined : transitionExecution(exec.observed_state, step.event)
    const next = moved?.ok === true ? moved.next : exec.observed_state
    const terminal = isTerminal(next)
    const due = Date.parse(at) - Date.parse(exec.last_observed_at) >= OBSERVE_WRITE_INTERVAL_MS
    if (next === exec.observed_state && !firstVisible && !due) return
    const record: ExecutionRef = {
      ...exec,
      observed_state: next,
      last_observed_at: at,
      ...(firstVisible ? { first_visible_event_at: at } : {}),
      // 轮次结束时按执行器分档记录压缩事实（DR-010；唯一判定点在 core-domain）。
      ...(terminal ? { ended_at: at, context_provenance: contextProvenanceOf(exec.executor_id) } : {}),
      ...(next === 'completed' ? { answer_digest: bodyDigestOf(this.answers.get(exec.execution_id) ?? '') } : {}),
      ...(next === 'stopped' && step?.event.type === 'turn_stopped' && step.event.stop_cause !== undefined ? { stop_cause: step.event.stop_cause } : {}),
      ...(event.kind === 'turn_completed' && event.context !== undefined ? { context_used: event.context.used, context_window: event.context.window } : {}), // F014 T016（DR-005）
    }
    await store.put('executions', record)
    if (!terminal) return
    // F015：执行终态的唯一出口——写终态的同一步把后快照入队，早于 Dispatch 结算与终态通知（design §5）。
    this.deps.workspaceSnapshots?.onExecutionTerminal(record)
    this.archiveStops.delete(exec.execution_id)
    this.answers.delete(exec.execution_id)
    this.ledger.clear(exec.execution_id)
    this.inputs.clear(exec.execution_id)
    // 用户点过停止：以实际终态结算 stop operation（通常 stopped；轮次先自然结束则是 completed）。
    const stopOp = this.deps.operations.get(stopOperationIdOf(exec.dispatch_id))
    if (stopOp?.state === 'pending') await this.deps.operations.settle(stopOp.operation_id, next, at)
    const settlement = settlementOf(next, step?.failure)
    const dispatch = store.get('dispatches', exec.dispatch_id)
    if (settlement === null || dispatch === undefined) return
    const settled = transitionDispatch(dispatch, { type: 'execution_settled', settlement })
    if (!settled.ok) return
    // F014 T009（DR-005）：额度失败的重置时刻与范围，与结算同一次写入。
    const ended = { ...dispatch, ...settled.next, settled_at: at, ...limitFieldsOf(settled.next.failure_code, step?.limit), ...(step?.detail === undefined ? {} : { failure_detail: step.detail }) }
    await store.put('dispatches', ended)
    this.deps.hooks?.terminal(ended)
  }

  /**
   * F018：审批请求先登记待答账本并判定——自动应答成功则不进入等待审批（不出卡、不闪进「等你决定」）；
   * 宿主工具误入策略层记协议错误（turn_failed / protocol）；其余进入 `waiting_approval`。
   * 某调用的 `tool_result` 到达即把它的待答项移出账本（CLI 侧已了结，如本机钩子抢先应答）。
   */
  private async stepFor(exec: ExecutionRef, event: ExecutorEvent): Promise<Step | undefined> {
    if (event.kind === 'tool_result') this.ledger.settleCall(exec.execution_id, event.callId)
    // F008：可应答提问进待作答账本（不可应答的只读提问不登记）。
    if (event.kind === 'input_request' && event.answerable !== false) {
      this.inputs.add(pendingInputOf(exec, event, this.deps.now())) // F044：题面与派工一并留在内存（收件箱附上）
    }
    if (event.kind !== 'approval_request') return transitionFor(event, exec.observed_state, this.ledger.size(exec.execution_id), this.inputs.size(exec.execution_id))
    const outcome = await intakeApprovalRequest(this.deps, this.ledger, exec, event)
    if (outcome === 'answered') return undefined
    return outcome === 'protocol' ? { event: { type: 'turn_failed' }, failure: 'protocol' } : { event: { type: 'approval_requested' } }
  }
}
