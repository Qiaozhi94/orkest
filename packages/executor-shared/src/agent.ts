/**
 * dsh Agent 运行时 face（spec FR-005 / AC-004 / design §5）。
 *
 * 硬要求（任何一条缺了都会在 dsh 命令路径上**静默**失效，见 spec 的 FR-005 scenario）：
 * - **自带 scope**：`scopeOf(agent.ctx) === agent`。用插件 ctx 顶替时，整条 prompt 会被
 *   折叠成 `session/agent-busy`，真实原因被吞——所以 scope 由 `createScope` 铸造，
 *   并由测试反向锁住。
 * - **暴露 `inbox.nextTurn` / `inbox.nextStep`**：dsh 的 prompt 命令在准入前会读它们。
 * - **`status` 忠实**：不是 running 时 dsh 会拒绝 steer；谎报 running 会让队列与
 *   停止语义错位。
 * - **不缓存待投递消息**（delivery.ts 的纪律）。
 * - `followup` / `steer` / `inject` / `send` / `cancel` / `whenIdle` / `runMaintenance` 全部实现，且把自己映射到适配器的
 *   「新轮」或「引导」；`model`（dsh 0.2.2 必填）显式拒绝改选择、带图输入当场拒绝（`agent-model.ts`）。
 */

import { DISPOSE_TIMEOUT_MS, withinBudget } from './budget.ts'
import type { Context } from '@deepseek-ai/cordis'
import type { Scope } from '@deepseek-ai/dsh-scope'
import { ExecutorServiceError, executorFailure, isFailureClass, stampEvent } from '@qiaozhi/orkest-contracts'
import { hostScope } from './host-scope.ts'
import { assertNoImageContent, memberModelFace } from './agent-model.ts'
import { requestStop } from './stop-request.ts'
import { MinimalInbox, deliverSteer, deliverTurn, requireCapability, toRejection, userMessageRequestId, userMessageText } from './delivery.ts'
import type { DeliveryOutcome } from './delivery.ts'
import type { CancelCauseLike, ExecutorAgentOptions, ExecutorAgentStatus, SessionAppendLike } from './agent-types.ts'
import type { TurnOverrides } from './types.ts'

export type { CancelCauseLike, ExecutorAgentOptions, ExecutorAgentStatus, SessionAppendLike } from './agent-types.ts'

/**
 * 把真实执行器包装成 dsh Agent：CLI 的事件写进 session（路径①），
 * dsh 的输入投递给 CLI。
 */
export class ExecutorAgent {
  /** agent / session 共用身份。 */
  readonly id: string
  readonly session: SessionAppendLike
  /** agent 自己的作用域上下文——**不得**用插件 ctx 顶替。 */
  readonly ctx: Context
  /** dsh 读取的挂载选项；执行组合由适配器持有，这里不重复声明模型路由。 */
  readonly options: Readonly<Record<string, never>> = Object.freeze({})
  /** 恒空的最小 inbox（见 delivery.ts 的说明）。 */
  readonly inbox = new MinimalInbox()
  /** dsh 0.2.2 必填的 `Agent.model`：成员模型由组合决定（`agent-model.ts`）。 */
  readonly model = memberModelFace()

  private readonly scope: Scope
  private phase: ExecutorAgentStatus = 'idle'
  private idleWaiters: (() => void)[] = []
  private maintenance = new AbortController()
  private pumping: Promise<void> | undefined
  /** 停止请求号（F035-CODE-007：Core 按请求号把归档标记绑到具体那一次停止）。 */
  private stopRequests = 0
  private closed = false
  private exited = false
  private detached = false
  private lateWrites = 0

  private deps: ExecutorAgentOptions

  /**
   * @param options - 会话、父上下文、适配器会话与遥测。
   */
  constructor(deps: ExecutorAgentOptions) {
    this.deps = deps
    this.id = deps.sessionId
    this.session = deps.session
    // 宿主那份 dsh-scope：自带副本的作用域标记宿主读不到（BUG-20260929011，见 `host-scope.ts`）。
    this.scope = hostScope().module.createScope(deps.parentCtx, this)
    this.ctx = this.scope.ctx
  }

  /** 当前状态：`running` 当且仅当有一轮在飞。 */
  get status(): ExecutorAgentStatus {
    return this.phase
  }

  /** 轻量可达性：进程未退出且 agent 未释放（F003 据此判 ExecutionRef 落 `unknown` 还是继续观测——反映**进程是否还在**，
   * 不是「是否登记过」，否则 CLI 已经死掉的会话会被报成可达）。 */
  get alive(): boolean {
    return !this.closed && !this.exited
  }

  /** 起事件泵：把适配器事件源源不断写进 session，并在轮次终态结算状态。 */
  start(): void {
    this.pumping ??= this.pump()
  }

  /**
   * 标记「已受理的一轮已经在飞」。
   *
   * 由装配方在把首轮提示交给适配器后调用：适配器的 `status` 事件可能晚到，
   * 而在那之前 `steer` 必须已经可用（否则重启接管后的第一条引导会被自己人拒掉）。
   */
  noteTurnStarted(): void {
    this.wake()
  }

  private async pump(): Promise<void> {
    const executor = this.deps.executor
    try {
      for await (const event of executor.events) {
        // 复活（`revive`）之后旧执行器流的尾巴不再算数：它的状态会盖掉新进程的。
        if (executor !== this.deps.executor) return
        // 拉起 / 就绪的时刻由 `record()` 从事件自报的 elapsedMs 推出：在这里按排空时刻
        // 再标一次就是两套时钟，分段会被排空延迟污染（检视 F002-CODE-009）。
        this.deps.telemetry.record(event)
        this.deps.onEvent?.(event)
        for (const mapped of this.deps.mapper.push(event)) {
          this.append(mapped.type, mapped.data, mapped.surfaceOp)
        }
        if (event.kind === 'turn_completed' || event.kind === 'error') this.settle()
        else if (event.kind === 'status' && (event.state === 'running' || event.state === 'awaiting_approval' || event.state === 'awaiting_input')) this.wake()
        else if (event.kind === 'status' && (event.state === 'idle' || event.state === 'stopped' || event.state === 'exited')) {
          if (event.state === 'exited') this.exited = true
          this.settle()
        }
      }
    } catch (error) {
      // 泵异常必须有分类与日志：静默结束会让会话停在半开状态而界面上一切正常。
      this.deps.telemetry.recordFailure(executorFailure(error))
      this.deps.log?.(`[orkest] executor agent ${this.id}: 事件泵异常结束 ${String(error)}`)
    } finally {
      if (executor === this.deps.executor) this.settle()
    }
  }

  /**
   * 成员进程退出后，换入续接原 CLI 会话的新执行器并重起事件泵（BUG-20260929011，见 `member-revive.ts`）。
   * dsh 侧的注册、会话与写句柄都不动——换的只是 agent 背后的进程。
   * @param executor - 已按 `cliSessionId` 续接的适配器会话。
   */
  revive(executor: ExecutorAgentOptions['executor']): void {
    if (this.closed || !this.exited) throw new Error(`executor agent ${this.id}: 只有进程已退出、未释放的 agent 能换执行器`)
    const previous = this.deps.executor
    this.deps = { ...this.deps, executor }
    this.exited = false
    this.pumping = undefined
    void previous.dispose().catch((error: unknown) => {
      this.deps.log?.(`[orkest] executor agent ${this.id}: 已退出的适配器 dispose 失败 ${toRejection(error).message}`)
    })
    this.start()
  }

  executorSession(): ExecutorAgentOptions['executor'] { return this.deps.executor } // F014：当前进程的适配器会话（回收器取 recycle 动词）

  /** 接管会话被撤下（`detach`）之后调用：dsh 0.2.2 起撤下后的 append 会抛错，迟到的写入改为丢弃并记一条 debug（F052 FR-006）。 */
  markDetached(): void { this.detached = true }

  private append(type: string, data: unknown, surfaceOp?: 'append'): void {
    if (this.detached) {
      if (this.lateWrites++ === 0) this.deps.debug?.(`[orkest] executor agent ${this.id}: 会话已撤下，丢弃迟到的写入 ${type}（此后不再逐条记）`)
      return
    }
    if (surfaceOp === undefined) this.session.append(type, data)
    else this.session.append(type, data, { surfaceOp })
  }

  /** 一轮到达终态：状态回 idle 并唤醒 `whenIdle` 的等待者。 */
  private settle(): void {
    if (this.phase === 'idle') return
    this.phase = 'idle'
    const waiters = this.idleWaiters
    this.idleWaiters = []
    for (const resolve of waiters) resolve()
  }

  /** 处理异步投递的失败：记分类、如实关轮（不把失败轮记成正常结束），并留下可读日志；`followup` 失败要关掉已经开出的轮。 */
  private handleOutcome(outcome: DeliveryOutcome, kind: 'followup' | 'steer'): void {
    if (outcome.kind === 'delivered') return
    const { code, message } = outcome.rejection
    this.deps.telemetry.recordFailure(
      isFailureClass(code) ? executorFailure({ class: code, message }) : executorFailure(message),
    )
    this.deps.log?.(`[orkest] executor agent ${this.id}: ${kind} 投递失败 code=${code} ${message}`)
    // 公开事件流也要给出终态：只写会话日志的话，`events(sessionId)` 的订阅者永远等不到这一轮的结果（F002-CODE-015）。
    const at = this.deps.now?.() ?? Date.now()
    // elapsed 取「距本轮派工」的真实毫秒数：恒 0 会让这条事件在首响口径里撒谎（F002-CODE-023）。
    this.deps.onEvent?.(stampEvent({ kind: 'error', code, message }, at, this.deps.telemetry.elapsedAt(at)))
    if (kind === 'followup') {
      for (const mapped of this.deps.mapper.endTurn({ kind: 'error', error: { message, code } })) {
        this.append(mapped.type, mapped.data, mapped.surfaceOp)
      }
      this.settle()
    }
  }

  private wake(): void {
    this.phase = 'running'
  }

  /**
   * 新起一轮（dsh 的 `followup`）。
   * @param message - dsh `UserMessage`。
   * @param overrides - 按轮覆盖的模型 / 深度（续派路径用；dsh 自己的 followup 不传）。
   */
  followup(message: unknown, overrides?: TurnOverrides, executionId?: string): void {
    assertNoImageContent(message) // 带图当场拒绝（dsh 命令路径同步看到原因，F052 FR-005）
    const deliver = this.deps.routeFollowup
    void (deliver === undefined ? this.followupAndWait(message, overrides, executionId) : deliver(message, overrides, executionId)).catch(() => undefined)
  }

  rejectRoutedFollowup(error: unknown): void { this.handleOutcome({ kind: 'rejected', rejection: toRejection(error) }, 'steer') }

  /**
   * 新起一轮的**服务面**入口：等到适配器真的受理了才算成功。
   *
   * 适配器拒绝原样抛回调用方（AC-014、F002-CODE-015）。
   * @param message - dsh `UserMessage`。
   * @param overrides - 按轮覆盖的模型 / 深度。
   */
  async followupAndWait(message: unknown, overrides?: TurnOverrides, executionId?: string): Promise<void> {
    const text = userMessageText(message)
    // 新一轮＝新的遥测归属与新的分段 0 点（检视 F002-CODE-021）。
    if (executionId !== undefined) this.deps.telemetry.beginExecution(executionId, this.deps.now?.() ?? Date.now())
    this.deps.telemetry.markDispatched()
    for (const mapped of this.deps.mapper.beginTurn(text, { rpcId: userMessageRequestId(message) })) {
      this.append(mapped.type, mapped.data, mapped.surfaceOp)
    }
    this.wake()
    let outcome: DeliveryOutcome
    let stamp: { commit(): void; undo(): void } | void = undefined
    try {
      // F003 T037 ③：锚点先落盘、再交付。落盘失败就不交付——否则会出现「CLI 收到了、日志里没锚点」，
      // 重启对账会把这一轮判成未交付。
      // 只在配置了落盘时才让出事件循环：没有持久化的降级 profile 保持原来的同步交付时序。
      if (this.deps.flushLog !== undefined) await this.deps.flushLog()
      // 宿主工具盖章紧贴投递：写盘期间在飞轮次还在跑，提前盖章会把它的 handoff 错归到这一轮（F005-CODE-002）。
      stamp = this.deps.onTurnBegin?.(executionId)
      outcome = await deliverTurn(this.deps.executor, text, overrides)
    } catch (error) {
      outcome = { kind: 'rejected', rejection: toRejection(error) }
    }
    // 没投递出去：这一轮没有开始，宿主工具的盖章回到在飞轮次（否则在飞轮次的 handoff 被错归或当成非 Core 轮次拒收）。
    if (outcome.kind === 'delivered') stamp?.commit()
    else stamp?.undo()
    this.handleOutcome(outcome, 'followup')
    if (outcome.kind !== 'delivered') throw new ExecutorServiceError(outcome.rejection)
  }

  /**
   * 引导追加（dsh 的 `steer`，同步签名）。
   *
   * 同步能判定的拒绝当场抛出（能力位、无在飞轮次）；投递本身是异步的，
   * **投递成功才把 `user/message` 写进会话日志**——失败时不写，避免「已发送」的假象。
   */
  steer(message: unknown): void {
    this.assertSteerable(message)
    // dsh 的 face 是同步签名：这里只能 fire-and-forget，异步拒绝进日志。**服务面不要走这条路**——
    // 它有 `steerAndWait()`，能把拒绝原样抛回调用方（检视 F002-CODE-003）。
    void this.deliverSteerNow(message).catch((error: unknown) => {
      this.deps.log?.(`[orkest] executor agent ${this.id}: 引导追加被拒绝 ${toRejection(error).message}`)
    })
  }

  /**
   * 引导追加的**服务面**入口：等到适配器真的接受了才算成功。
   *
   * 同步能判定的拒绝照旧当场抛；异步拒绝以结构化错误 reject——服务方法报成功而消息
   * 其实没送到，是「已发送」假象的源头（spec §5：要么投递、要么立即拒绝）。
   * @param message - dsh `UserMessage`。
   */
  async steerAndWait(message: unknown): Promise<void> {
    this.assertSteerable(message)
    await this.deliverSteerNow(message)
  }

  /** 停止当前轮并等适配器的权威结论（拒绝原样抛回调用方）。 */
  async stopAndWait(cause?: CancelCauseLike): Promise<void> {
    this.maintenance.abort(cause)
    try {
      await this.deps.executor.stop()
    } catch (error) {
      throw new ExecutorServiceError(toRejection(error))
    }
  }

  /** 同步前置：带图、能力位与在飞轮次，都是「当场能判定」的拒绝。 */
  private assertSteerable(message: unknown): void {
    assertNoImageContent(message)
    requireCapability(this.deps.capabilities, 'steer_followup', '引导追加', this.deps.executor.executorId)
    if (this.phase !== 'running') {
      throw new ExecutorServiceError({
        code: 'not_deliverable',
        message: `${this.deps.executor.executorId} 当前没有在飞轮次：引导追加只在运行中有效（排队追加不可用）`,
      })
    }
  }

  /** 真正投递：成功才把 `user/message` 写进会话日志，失败抛结构化拒绝。 */
  private async deliverSteerNow(message: unknown): Promise<void> {
    const text = userMessageText(message)
    const rpcId = userMessageRequestId(message)
    const outcome = await deliverSteer(this.deps.executor, text, this.deps.capabilities, this.deps.executor.executorId)
    if (outcome.kind !== 'delivered') throw new ExecutorServiceError(outcome.rejection)
    this.append('user/message', {
      id: `${this.id}-steer-${Date.now()}`,
      role: 'user',
      source: rpcId === undefined ? { kind: 'user' } : { kind: 'user', rpcId },
      content: [{ type: 'text', text }],
    }, 'append')
  }

  /** 注入上下文：对执行器等价于「引导」（同轮注入），语义差异由上层记录。 */
  inject(message: unknown): void {
    this.steer(message)
  }

  /** dsh 的通用投递入口：按目标边界分派到新轮或引导。 */
  send(message: unknown, target: 'next-turn' | 'next-step', wakeup: boolean): void {
    if (target === 'next-turn') this.followup(message)
    else if (wakeup || this.phase === 'running') this.steer(message)
    else this.followup(message)
  }

  /** 取消：停当前轮；`keepInbox` 对恒空 inbox 无意义（保留参数形状）。 */
  cancel(cause?: CancelCauseLike, _options?: { keepInbox?: boolean }): void {
    this.maintenance.abort(cause)
    requestStop(this.deps, this.id, `${this.id}#${++this.stopRequests}`)
  }

  /** 等待到达空闲（没有在飞轮次与维护任务）。 */
  async whenIdle(): Promise<void> {
    if (this.phase === 'idle') return
    await new Promise<void>(resolve => { this.idleWaiters.push(resolve) })
  }

  /** 在空闲期跑一次维护任务；期间的投递照常按纪律处理。 */
  async runMaintenance<T>(task: (signal: AbortSignal) => Promise<T>): Promise<T> {
    return task(this.maintenance.signal)
  }

  /** 释放：停适配器会话、拆 scope（幂等）。 */
  async dispose(): Promise<void> {
    if (this.closed) return
    this.closed = true
    this.maintenance.abort({ kind: 'disposed' })
    // 适配器 dispose 失败不阻断释放，但**不能静默**：进程可能没收掉（F002-CODE-006 R2：原来是 `.catch(() => undefined)`）。
    const disposing = this.deps.executor.dispose().catch((error: unknown) => {
      this.deps.log?.(`[orkest] executor agent ${this.id}: 适配器 dispose 失败 ${toRejection(error).message}`)
    })
    // F033 FR-012：有上限地等（单个 2 秒）；超限只放弃等待，进程回收仍在 seam 里进行。
    const limit = this.deps.disposeTimeoutMs ?? DISPOSE_TIMEOUT_MS
    if (!await withinBudget(disposing, limit)) this.deps.log?.(`[orkest] executor agent ${this.id}: 适配器 dispose 超时（${limit}ms），不再等待`)
    this.settle()
    await this.scope.dispose()
  }
}

export { assertAgentFace } from './agent-face.ts'
