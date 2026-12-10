/**
 * claude stream-json 会话（FR-003 / FR-004 / FR-007 / FR-008）。
 *
 * 状态机（spec §5 的观测口径）：
 * `starting` --initialize 控制帧应答--> `ready` --起轮次--> `running`
 * --反向 can_use_tool--> `awaiting_approval` --应答--> `running`
 * --result 正常--> `idle`；`interrupt` 后 result 带 `aborted_streaming` --> `stopped`
 * 进程退出 --> `exited`（事件迭代结束）。
 *
 * 两条硬约束在这里落地：
 * - **不缓存待投递消息**（spec 不变量 5）：`steer()` 只在真有在飞轮次时写 stdin，否则立即抛
 *   `not_deliverable`；
 * - **进程一律由 runner 提供**：本类只拿 `ManagedProcess`，没有任何 spawn / kill 代码。
 */

import { ExecutorServiceError, executorFailure, stampEvent } from '@qiaozhi/orkest-contracts'
import type {
  ApprovalResponse,
  ApprovalTier,
  ExecutorFailure,
  ExecutorEvent,
  ExecutorEventDraft,
  ExecutorId,
  ExecutorState,
  SessionRef,
} from '@qiaozhi/orkest-contracts'
import type { ManagedProcess } from '@qiaozhi/orkest-runner-local'

import { ControlChannel } from './control.ts'
import { handleClaudeFrame } from './frames.ts'
import type { FrameEffects, TurnLimitState } from './frames.ts'
import { EventQueue } from './queue.ts'
import { HostToolRelay, removeIfEmpty } from './host-tool-relay.ts'
import { ProcessLifecycle } from './lifecycle.ts'
import { STOP_ESCALATION_MS, StopEscalation } from './stop-escalation.ts'
import { crossSessionBreach } from './isolation.ts'
import type { ClaudeFrame, ClaudeSessionOptions, ExecutorSession } from './types.ts'

/** `initialize` 应答预算（实测约 1.5s；跨执行器惯例 30s）。 */
export const HANDSHAKE_TIMEOUT_MS = 30_000

export class ClaudeSession implements ExecutorSession {
  readonly executorId: ExecutorId
  readonly executionId: string
  readonly #process: ManagedProcess
  readonly #queue = new EventQueue()
  readonly #control: ControlChannel
  readonly #effects: FrameEffects
  /** 本轮是否被额度挡下（BUG-20261004008，见 `frames.ts`）。 */
  readonly #turnLimit: TurnLimitState = { rateLimitRejected: false }
  #exitSettled: () => void = () => undefined // F014：退出收尾（`exited` 已发出）的信号，回收等它
  readonly #exitHandled = new Promise<void>(resolve => { this.#exitSettled = resolve })
  readonly #acceptedAt: number
  readonly #prompt: string
  readonly #resumeSessionId: string | undefined
  /** 进程的工作目录（审批摘要的 cwd，F018）。 */
  readonly #workspace: string | undefined
  /** 已发出但未应答的审批请求：requestId → 工具入参（allow 应答要原样带回 updatedInput）。 */
  readonly #approvals = new Map<string, unknown>()
  /** 本进程声明的宿主工具名（不带前缀）；没带工具 → undefined。 */
  readonly #hostToolsDeclared: readonly string[] | undefined
  /** 宿主工具的帧处理（`host-tool-relay.ts`）。 */
  readonly #relay: HostToolRelay
  readonly #sealed: { readonly projectDir: string } | undefined
  readonly #lifecycle: ProcessLifecycle
  #claudeSessionId: string | undefined
  #state: ExecutorState = 'starting'
  #turnActive = false
  #stopRequested = false
  #isolationBreached = false
  #exited = false
  #disposed = false
  readonly #stopEscalation: StopEscalation

  constructor(options: ClaudeSessionOptions) {
    this.executorId = options.executorId
    this.executionId = options.executionId
    this.#process = options.process
    this.#prompt = options.prompt
    this.#resumeSessionId = options.resumeSessionId
    this.#workspace = options.workspace
    this.#hostToolsDeclared = options.hostTools === undefined ? undefined : options.hostTools.map(t => t.name)
    this.#sealed = options.sealed
    this.#stopEscalation = new StopEscalation(options.stopEscalationMs ?? STOP_ESCALATION_MS, ms => {
      if (!this.#turnActive || this.#exited) return
      this.#endTurn(true)
      this.#lifecycle.terminateFor(executorFailure('process_exit', `claude 在 interrupt 之后 ${String(ms)}ms 内未结束本轮：已结束进程`))
    })
    this.#relay = new HostToolRelay({
      declared: this.#hostToolsDeclared,
      handler: options.onHostToolCall,
      sealed: options.sealed !== undefined,
      write: payload => { this.#write(payload) },
      emit: draft => { this.#emit(draft) },
      interrupt: () => { try { this.#control.send('interrupt') } catch { /* 进程已退出：共享层会随后释放 */ } },
      closed: () => this.#exited || this.#disposed,
    })
    this.#acceptedAt = Date.now()
    this.#control = new ControlChannel({
      write: payload => this.#write(payload),
      onUnmatched: frame => {
        // 我们不等待的应答（例如 interrupt 的回执）落 raw：不丢信息，也不当成协议错误。
        this.#emit({
          kind: 'raw',
          sourceType: `control_response:${frame.response?.subtype ?? 'unknown'}`,
          payload: frame,
        })
      },
    })
    this.#effects = {
      emit: draft => this.#emit(draft),
      observeSessionId: sessionId => {
        this.#claudeSessionId = sessionId
      },
      turnEnded: aborted => this.#endTurn(aborted),
      approvalPending: (requestId, input) => {
        this.#approvals.set(requestId, input)
        this.#emitStatus('awaiting_approval')
      },
    }
    this.#emitStatus('starting')
    this.#lifecycle = new ProcessLifecycle({
      process: this.#process,
      handleLine: line => this.#handleLine(line),
      emitFailure: failure => this.#emitFailure(failure),
      exited: (unexpected, stderrTail) => this.#onExit(unexpected, stderrTail),
    })
  }

  /** 当前观测状态（冻结接口之外的只读面，供诊断与测试使用）。 */
  get state(): ExecutorState {
    return this.#state
  }

  get hostToolsDeclared(): readonly string[] | undefined {
    return this.#hostToolsDeclared
  }

  /** CLI 侧会话标识：优先用帧里报的，其次用 `--resume` 的目标。 */
  get sessionRef(): SessionRef {
    return { executorId: this.executorId, sessionId: this.#claudeSessionId ?? this.#resumeSessionId ?? '' }
  }

  get events(): AsyncIterable<ExecutorEvent> {
    return this.#queue
  }

  /** 起会话：写 `initialize` 控制帧，应答后 `ready` 并（有提示时）起第一轮。 */
  async start(): Promise<void> {
    try {
      await this.#control.request('initialize', {}, HANDSHAKE_TIMEOUT_MS)
    } catch (error) {
      // 进程在握手期间退出：退出收尾已带着退出码与 stderr 报过失败；释放则不是失败。
      if (this.#exited || this.#disposed) return
      const failure = executorFailure(error)
      this.#lifecycle.terminateFor({ ...failure, message: `${failure.message}${this.#lifecycle.stderrNote()}` })
      return
    }
    if (this.#exited || this.#disposed) return
    this.#emitStatus('ready')
    if (this.#prompt.length > 0) this.#startTurn(this.#prompt)
  }

  /**
   * 运行中引导追加：写 user 帧进**当前轮**。
   * @throws ExecutorServiceError `not_deliverable` —— 没有在飞轮次（或进程已退出）时立即拒绝，不缓存。
   */
  async steer(message: string): Promise<void> {
    if (this.#exited) throw this.#refuse('process_exit', 'claude 进程已退出，无法追加')
    if (!this.#turnActive) {
      throw this.#refuse(
        'not_deliverable',
        'claude 当前没有在飞的轮次：运行中追加是同一轮内的注入（引导），适配器不缓存待投递消息（要么立即投递、要么立即拒绝）',
      )
    }
    this.#writeUserFrame(message)
  }

  /**
   * 停止当前轮：`control_request{subtype:"interrupt"}`；终态由随后的 result 帧给出。
   * 时限内轮次没结束就判 stopped 并结束进程（先 stopped 后 error：停止是用户意图，不能记成故障）。
   */
  async stop(): Promise<void> {
    if (this.#exited) throw this.#refuse('process_exit', 'claude 进程已退出，无法停止')
    this.#stopRequested = true
    this.#control.send('interrupt')
    if (this.#turnActive) this.#stopEscalation.arm()
  }

  /**
   * 回送审批决定。
   * @throws ExecutorServiceError `not_deliverable` —— requestId 不是当前挂起的审批请求。
   */
  async approve(response: ApprovalResponse): Promise<void> {
    if (this.#exited) throw this.#refuse('process_exit', 'claude 进程已退出，无法应答审批')
    if (!this.#approvals.has(response.requestId)) {
      throw this.#refuse('not_deliverable', `没有挂起的审批请求：${response.requestId}`)
    }
    const input = this.#approvals.get(response.requestId)
    this.#approvals.delete(response.requestId)
    const decision =
      response.decision === 'allow'
        ? { behavior: 'allow', updatedInput: input ?? {} }
        : { behavior: 'deny', message: response.reason ?? 'denied by orkest' }
    this.#write({
      type: 'control_response',
      response: { subtype: 'success', request_id: response.requestId, response: decision },
    })
    // 还有并行的待答请求时仍在等，不报 running（F018-CODE-004：界面据 running 判定卡片已应答）
    if (this.#approvals.size === 0) this.#emitStatus('running')
  }

  /**
   * 同一会话再起一轮（追加到下一个 `turn_completed` 为止）。
   * @throws ExecutorServiceError `session_busy` —— 一轮还在飞；`not_deliverable` —— 空提示。
   */
  async continue(prompt: string, overrides?: { readonly model?: string; readonly effort?: string; readonly approvalTier?: ApprovalTier }): Promise<void> {
    // claude 的模型 / 深度只在**进程启动参数**里下发，同一进程内的追加轮次换不了。
    // 静默忽略会让调用方以为换了（检视 F002-CODE-004）：明确拒绝，让它新起一次执行。
    // 审批档不在此列：严格档注入随进程启动，运行中改档不重启进程、也不拒绝续派，提示由 Core 给出（F018 design §5.5）。
    if (overrides?.model !== undefined || overrides?.effort !== undefined) {
      throw new ExecutorServiceError({
        code: 'unsupported',
        message: 'claude-code 不支持按轮切换模型 / 思考深度：二者随 --model / --effort 在进程启动时下发，换档请新起一次执行',
        details: { ...(overrides.model === undefined ? {} : { model: overrides.model }), ...(overrides.effort === undefined ? {} : { effort: overrides.effort }) },
      })
    }
    if (this.#exited || this.#lifecycle.terminating) throw this.#refuse('process_exit', 'claude 进程已退出（或正在结束），无法续派')
    if (this.#turnActive) throw this.#refuse('session_busy', 'claude 会话已有一轮在飞：同一时刻只允许一轮')
    if (prompt.length === 0) throw this.#refuse('not_deliverable', '空提示不构成一轮：拒绝而不是发一条空消息')
    this.#startTurn(prompt)
  }

  /** F014：回收空闲进程——不报失败、只发 `exited`；进程已退出或已释放时幂等。 */
  async recycle(): Promise<void> {
    if (!this.#exited && !this.#disposed) await this.#lifecycle.recycle(this.#exitHandled)
  }

  /** 释放进程与协议连接（幂等）；事件迭代随之结束。 */
  async dispose(): Promise<void> {
    if (this.#disposed) return
    this.#disposed = true
    try {
      this.#process.endStdin()
    } catch {
      /* stdin 可能已关闭 */
    }
    this.#control.fail(new Error('claude 会话已释放'))
    await this.#process.terminate().catch(() => undefined)
    if (this.#sealed !== undefined) {
      // 必须在进程**退出之后**删：Claude 退出时仍会写盘，提前删会被重建（探针实测）。
      await this.#process.exit.catch(() => undefined)
      removeIfEmpty(this.#sealed.projectDir)
    }
    this.#queue.close()
  }

  #startTurn(prompt: string): void {
    this.#turnActive = true
    this.#stopRequested = false
    this.#writeUserFrame(prompt)
    this.#emitStatus('running')
  }

  #endTurn(aborted: boolean): void {
    this.#stopEscalation.disarm()
    this.#turnActive = false
    // 轮次结束（含停止）：本轮没答的请求 CLI 已不再等，退出待答——否则它们一直计数，下一轮答完也不报 running（F018-CODE-008）
    this.#approvals.clear()
    const stopped = this.#stopRequested || aborted
    this.#stopRequested = false
    this.#emitStatus(stopped ? 'stopped' : 'idle')
  }

  #writeUserFrame(text: string): void {
    this.#write({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } })
  }

  #write(payload: Record<string, unknown>): void {
    if (this.#exited) throw this.#refuse('process_exit', 'claude 进程已退出，写不进 stdin')
    this.#process.write(`${JSON.stringify(payload)}\n`)
  }

  #refuse(code: 'process_exit' | 'not_deliverable' | 'session_busy', message: string): ExecutorServiceError {
    return new ExecutorServiceError({ code, message })
  }

  #emitStatus(state: ExecutorState): void {
    this.#state = state
    const sessionId = this.sessionRef.sessionId
    this.#emit({ kind: 'status', state, ...(sessionId.length > 0 ? { sessionId } : {}) })
  }

  #emit(draft: ExecutorEventDraft): void {
    const at = Date.now()
    this.#queue.push(stampEvent(draft, at, at - this.#acceptedAt))
  }

  #emitFailure(failure: ExecutorFailure): void {
    this.#emit({ kind: 'error', code: failure.class, message: failure.message })
  }

  /** 失败先于 `exited` 发出：队列一关，之后的 push 都是空操作，原因就丢了。 */
  #onExit(unexpected: ExecutorFailure | undefined, stderrTail: readonly string[]): void {
    this.#exited = true
    this.#stopEscalation.disarm()
    this.#control.fail(new Error('claude 进程已退出'))
    this.#approvals.clear()
    this.#turnActive = false
    if (!this.#disposed) {
      if (unexpected !== undefined) {
        if (stderrTail.length > 0) this.#emit({ kind: 'raw', sourceType: 'orkest/stderr-tail', payload: stderrTail })
        this.#emitFailure(unexpected)
      }
      this.#emitStatus('exited')
    }
    this.#queue.close()
    this.#exitSettled()
  }

  /**
   * ADR-0012 决策 3：init 帧出现 `ListAgents`（或没有工具清单、核验不了）= 跨会话隔离没生效。报 `protocol` 并**结束进程**——
   * 只中断本轮不够，长驻会话的后续轮次仍会在可被投递的进程里跑。只报一次。
   */
  #checkIsolation(frame: ClaudeFrame): void {
    if (this.#isolationBreached) return
    const breach = crossSessionBreach((frame as { tools?: unknown }).tools)
    if (breach === undefined) return
    this.#isolationBreached = true
    this.#lifecycle.terminateFor(executorFailure({ class: 'protocol', message: breach }))
  }

  #handleLine(line: string): void {
    const text = line.trim()
    if (text.length === 0) return
    let frame: ClaudeFrame
    try {
      frame = JSON.parse(text) as ClaudeFrame
    } catch {
      this.#emit({ kind: 'raw', sourceType: 'unparsed', payload: text.slice(0, 500) })
      return
    }
    if (frame.type === 'control_response' && this.#control.handle(frame)) return
    // 封闭形态的 init 核验更严（宿主工具以外一律越界），这里只管普通会话。
    if (frame.type === 'system' && frame.subtype === 'init' && this.#sealed === undefined) this.#checkIsolation(frame)
    if (this.#relay.intercept(frame)) return
    handleClaudeFrame(frame, this.#effects, this.#turnLimit, this.#workspace)
  }
}

