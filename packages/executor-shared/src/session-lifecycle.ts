/** 会话生命周期：起一次执行、接成 dsh Agent、释放（spec FR-004 / FR-005 / FR-006）。 */

import {
  DEFAULT_APPROVAL_TIER,
  ExecutorServiceError,
  acceptedExecution,
  capabilityBits,
  executorFailure,
  isFailureClass,
  isPrivateCodexExecutor,
  type ExecutionAccepted,
  type ExecutorEvent,
  type ExecutorId,
  type StartExecutionRequest,
} from '@qiaozhi/orkest-contracts'

import type { AdapterRegistry } from './adapter-registry.ts'
import { ExecutorAgent, assertAgentFace } from './agent.ts'
import type { SessionAppendLike } from './agent.ts'
import type { SessionEventHub } from './events.ts'
import type { HostToolRouter } from './host-tool-router.ts'
import { SessionEventMapper, UNKNOWN_MODEL } from './mapping.ts'
import { beginAnchoredTurn, closeAnchoredTurn } from './anchored-turn.ts'
import type { PendingRequests } from './pending-requests.ts'
import { bindStoredSession, persistOwnership, rememberCliSession } from './stored-session.ts'
import type { RegistryDeps, StoredSessionHandleLike } from './stored-session.ts'
import { unwind, type RollbackStep } from './rollback.ts'
import { ExecutorTelemetry } from './telemetry.ts'
import { RELEASE_ALL_TIMEOUT_MS, withinBudget } from './budget.ts'
import type { ExecutorAdapter, ExecutorSession, TurnOverrides } from './types.ts'

/** 会话生命周期的协作者（由注册表注入）。 */
export interface LifecycleCollaborators {
  readonly routeFollowup?: (sessionId: string, message: unknown, overrides?: TurnOverrides, executionId?: string) => Promise<void>
  readonly routeSteer?: (sessionId: string, message: unknown) => Promise<void>
  readonly shouldRouteDirect?: () => boolean
  readonly deps: RegistryDeps
  readonly adapters: AdapterRegistry
  readonly hub: SessionEventHub
  readonly pending: PendingRequests
  readonly now: () => number
  readonly nextExecutionId: () => string
  readonly hostTools: HostToolRouter // 宿主工具路由（F005 T030）：start / takeover 拉起时带上登记的工具，调用按会话盖章
  readonly memberMarks: import('./member-mark.ts').MemberMarks // F014 T014：成员进程标记（内存读数按它找进程）
}

/** 会话表 + 生命周期操作。 */
export class SessionLifecycle {
  private readonly storedSessions = new Map<string, StoredSessionHandleLike>()
  private readonly agents = new Map<string, ExecutorAgent>()
  private readonly executorSessions = new Map<string, ExecutorSession>()
  /** dsh 的 agent 注销函数（register 的反向动作）：release 必须调用它。 */
  private readonly agentDisposers = new Map<string, () => void | Promise<void>>()

  private readonly deps: RegistryDeps
  private readonly adapters: AdapterRegistry
  private readonly hub: SessionEventHub
  private readonly pending: PendingRequests
  private readonly now: () => number
  private readonly nextExecutionId: () => string
  private readonly hostTools: HostToolRouter
  private readonly memberMarks: LifecycleCollaborators['memberMarks']
  private readonly routeFollowup: LifecycleCollaborators['routeFollowup']
  private readonly routeSteer: LifecycleCollaborators['routeSteer']
  private readonly shouldRouteDirect: LifecycleCollaborators['shouldRouteDirect']

  /** @param collaborators - 宿主依赖、适配器表、事件广播、待应答表、时钟与成员标记。 */
  constructor(collaborators: LifecycleCollaborators) {
    this.deps = collaborators.deps; this.adapters = collaborators.adapters; this.hub = collaborators.hub; this.pending = collaborators.pending
    this.now = collaborators.now; this.nextExecutionId = collaborators.nextExecutionId; this.hostTools = collaborators.hostTools
    this.memberMarks = collaborators.memberMarks; this.routeFollowup = collaborators.routeFollowup
    this.routeSteer = collaborators.routeSteer; this.shouldRouteDirect = collaborators.shouldRouteDirect
  }

  /** 取已注册的 agent（控制面用）。 */
  agent(sessionId: string): ExecutorAgent | undefined { return this.agents.get(sessionId) }

  /** 该会话的适配器 id（能力闸用）。 */
  executorOf(sessionId: string): ExecutorId | undefined { return this.executorSessions.get(sessionId)?.executorId }

  /** F014 T012：本实例已注册 agent 的全部会话 id（空闲回收器扫描用）。 */
  sessionIds(): readonly string[] { return [...this.agents.keys()] }

  /**
   * 起一次执行。
   *
   * **每个已产生的副作用都进回滚栈**：任何一步失败都把前面几步原样撤回（检视
   * F002-CODE-006）。此前 open 失败只记遥测就抛，已经建好的持久化写句柄留在那里，
   * 该会话的写所有权被一个永远跑不起来的执行占着。
   * @param request - 受理入参。
   */
  async start(request: StartExecutionRequest, lifecycleGeneration?: number): Promise<ExecutionAccepted> {
    const entry = this.adapters.require(request.executorId)
    await this.adapters.ensureProbed(request.executorId)
    // F003 T037 ②：调用方预分配的 executionId 原样用作回执与锚点。
    const executionId = request.executionId ?? this.nextExecutionId()
    const sessionId = request.sessionId ?? `${request.executorId}:${executionId}`
    const telemetry = new ExecutorTelemetry({ executionId, sessionId, executorId: request.executorId, now: this.now })
    telemetry.markDispatched()
    const rollback: RollbackStep[] = []

    try {
      const session = this.deps.sessions.create(sessionId, { meta: { cwd: request.workspace } })

      // 先绑持久化句柄，再拉起进程：绑定失败必须**在产生任何副作用之前**失败，
      // 否则会留下一个跑着但永远不会落盘的会话（接管能力静默消失）。
      const stored = await bindStoredSession(this.deps, sessionId, session)
      if (stored !== undefined) {
        this.storedSessions.set(sessionId, stored)
        rollback.push({
          what: '持久化写句柄',
          undo: async () => {
            this.storedSessions.delete(sessionId)
            await stored.close()
          },
        })
      }

      // F003 T037 ①③：锚点先写并落盘，再把首轮 prompt 交给 CLI（见 anchored-turn.ts）。
      const mapper = beginAnchoredTurn(session, { sessionId, executorId: request.executorId, model: request.model, prompt: request.prompt, executionId })
      await this.flushLog()
      let opened: ExecutorSession
      // 首轮属于本次执行：进程在 open 之后就可能调用宿主工具，盖章必须先就位。
      this.hostTools.beginTurn(sessionId, executionId).commit()
      rollback.push({ what: '宿主工具路由', undo: () => { this.hostTools.forget(sessionId) } })
      try {
        opened = await this.openSession(entry.adapter, request, sessionId, executionId, telemetry)
      } catch (error) {
        closeAnchoredTurn(session, mapper, error)
        await this.flushLog().catch(() => undefined)
        throw error
      }
      rollback.push({ what: '适配器会话', undo: () => opened.dispose() })
      this.hostTools.opened(sessionId, opened)
      telemetry.markSpawned()
      this.adopt(sessionId, session, opened, telemetry, executionId, request.model, { mapper })
      rollback.push({ what: 'agent 注册与会话表', undo: () => this.forget(sessionId) })
      // CLI 侧会话标识是重启接管 resume 的唯一来源（DR-001）：受理时就把适配器报的
      // sessionRef 落进所有权记录，别等到关机前再补——那时进程可能已经没了。
      await persistOwnership(this.deps, this.now, sessionId, request.executorId, 'registered', opened.sessionRef.sessionId, request.workspace, request.approvalTier ?? DEFAULT_APPROVAL_TIER, opened.launchMajor, lifecycleGeneration)

      return acceptedExecution(sessionId, executionId)
    } catch (error) {
      await unwind(rollback, sessionId, this.deps.log)
      throw error
    }
  }

  /** 让会话日志落盘（F003 T037 ③）：全局 flush 同时覆盖新起与接管会话；无持久化（降级）时 no-op。 */
  async flushLog(): Promise<void> {
    await this.deps.persistence?.flush?.()
  }

  /** 拉起适配器会话；失败按稳定分类抛出（退化成 protocol 会让「缺二进制」不可区分，TR-003）。 */
  private async openSession(
    adapter: ExecutorAdapter,
    request: StartExecutionRequest,
    sessionId: string,
    executionId: string,
    telemetry: ExecutorTelemetry,
  ): Promise<ExecutorSession> {
    try {
      return await adapter.open({
        executionId,
        workspace: request.workspace,
        prompt: request.prompt,
        approvalTier: request.approvalTier ?? DEFAULT_APPROVAL_TIER, // F018 IR-004：同一值写进 launch_approval_tier
        ...(request.model === undefined ? {} : { model: request.model }),
        ...(request.effort === undefined ? {} : { effort: request.effort }),
        ...(request.configId === undefined ? {} : { configId: request.configId }),
        ...(request.expectedHostToolChannel === undefined ? {} : { expectedHostToolChannel: request.expectedHostToolChannel }),
        ...this.hostTools.openInput(sessionId), env: this.memberMarks.issue(sessionId), // F014 T014：成员标记
      })
    } catch (error) {
      const failure = error instanceof ExecutorServiceError && isFailureClass(error.code)
        ? executorFailure({ class: error.code, message: error.message })
        : executorFailure(error)
      telemetry.recordFailure(failure)
      throw new ExecutorServiceError({
        code: failure.class,
        message: failure.message,
        ...(failure.detail === undefined ? {} : { details: failure.detail }),
      })
    }
  }

  /**
   * 把一个适配器会话接成 dsh Agent：构造 face → 自检 → 注册 → 起泵 → 标记轮次在飞。
   *
   * `start` 与「重启接管」共用这一条路径——两条路径各写一份必然漂移（F001 的
   * `partial-symmetric-fix` 教训）。
   * @param sessionId - dsh session id。
   * @param session - 已创建 / 已 prepare 的 dsh session。
   * @param opened - 适配器打开的协议会话。
   * @param telemetry - 该次执行的遥测（接管路径会新建一个）。
   * @param executionId - 执行 id。
   * @param model - CLI 报告的模型 id（未知时写 unknown，不美化）。
   * @param options - 是否由本方法负责注册 / 起泵（接管路径两者都关）。
   * @returns 已注册并已起泵的 agent。
   */
  adopt(
    sessionId: string,
    session: SessionAppendLike,
    opened: ExecutorSession,
    telemetry?: ExecutorTelemetry,
    executionId: string = sessionId,
    model?: string,
    options: { readonly register?: boolean; readonly start?: boolean; readonly mapper?: SessionEventMapper; readonly restored?: readonly unknown[] } = {},
  ): ExecutorAgent {
    const executorId = opened.executorId
    const route = isPrivateCodexExecutor(executorId) || this.shouldRouteDirect?.() === true ? this.routeFollowup : undefined
    const steerRoute = this.shouldRouteDirect?.() === true ? this.routeSteer : undefined
    const ownTelemetry = telemetry ?? new ExecutorTelemetry({ executionId, sessionId, executorId, now: this.now })
    const mapper = options.mapper ?? SessionEventMapper.resuming({ sessionId, executorId, model: model ?? UNKNOWN_MODEL }, options.restored ?? [])
    const agent = new ExecutorAgent({
      sessionId, session, parentCtx: this.deps.parentCtx as never, executor: opened,
      capabilities: this.adapters.bits(executorId) ?? capabilityBits(), telemetry: ownTelemetry, mapper,
      ...(route === undefined ? {} : { routeFollowup: (message, overrides, executionId) => route(sessionId, message, overrides, executionId) }),
      ...(steerRoute === undefined ? {} : { routeSteer: message => steerRoute(sessionId, message) }),
      onEvent: event => { this.handleEvent(sessionId, event) }, onTurnBegin: id => this.hostTools.beginTurn(sessionId, id), now: this.now, flushLog: () => this.flushLog(),
      ...(this.deps.log === undefined ? {} : { log: this.deps.log }), ...(this.deps.debug === undefined ? {} : { debug: this.deps.debug }), ...(this.deps.disposeTimeoutMs === undefined ? {} : { disposeTimeoutMs: this.deps.disposeTimeoutMs }),
    })
    assertAgentFace(agent)
    // 接管路径由 takeover.ts 负责注册（它把 register 当作生命周期的一步），
    // 这里必须能关掉，否则同一个 agent 会被注册两次——实测报
    // 「agent "…" is already registered」。
    if (options.register !== false) {
      // 注销函数必须留下：丢掉它等于「注册了但永远注销不掉」，release 之后 dsh 侧
      // 仍解析得到这个 agent（检视 F002-CODE-006）。
      const dispose = this.deps.agents.register(agent)
      if (typeof dispose === 'function') this.agentDisposers.set(sessionId, dispose)
    }
    // **注册成功之后**才写会话表：写在前面的话，自检或注册一抛错，会话表里就留下一个
    // 永远注销不掉的条目，`sessionAlive()` 对一个根本没起来的会话回 true（检视 R2 复核）。
    this.agents.set(sessionId, agent)
    this.executorSessions.set(sessionId, opened)
    // 同一个 sessionId 可能是被重建的（回滚后重试、接管）：重开回放，seq 继续往前
    //（检视 F002-CODE-019 / 020）。
    this.hub.open(sessionId)
    if (options.start !== false) {
      agent.start()
      agent.noteTurnStarted()
    }
    return agent
  }

  /** 成员进程退出后原地复活：新执行器换进原 agent（BUG-20260929011，见 `member-revive.ts`）。 */
  revive(sessionId: string, opened: ExecutorSession): void {
    const agent = this.agents.get(sessionId)
    if (agent === undefined) throw new ExecutorServiceError({ code: 'unknown_session', message: `会话 ${sessionId} 不在本实例：无从复活` })
    agent.revive(opened)
    this.executorSessions.set(sessionId, opened)
  }

  /** 接管完成（takeover.ts 已注册）之后起事件泵：顺序反了会先于注册开始写会话。 */
  activate(sessionId: string): void {
    this.agents.get(sessionId)?.start()
  }

  /**
   * 释放一个会话（插件卸载 / 进程退出）。
   *
   * **每一步都独立兜底**：原来是线性 await，`dispose()` 一抛错，后面的 flush / close /
   * 释放写所有权全被跳过——句柄泄漏，磁盘上的会话一直是「被占用」，下次启动 claim 撞死
   * （检视 F002-CODE-006 的 R2 复核）。顺序不变（停泵 → flush → close → 释放写所有权），
   * 变的是「一步失败不影响后面几步」。
   * @param sessionId - dsh session id。
   */
  async release(sessionId: string): Promise<void> {
    const agent = this.agents.get(sessionId)
    const stored = this.storedSessions.get(sessionId)
    this.storedSessions.delete(sessionId)
    await this.step(sessionId, '注销与清表', () => this.forget(sessionId))
    await this.step(sessionId, 'agent dispose', async () => { await agent?.dispose() })
    if (stored !== undefined) {
      await this.step(sessionId, 'flush', () => stored.flush())
      await this.step(sessionId, 'close', () => stored.close())
    }
    await this.step(sessionId, '释放写所有权', async () => { await this.deps.releaseSession?.(sessionId) })
  }

  /** 跑一步释放动作：失败只记可读日志，不打断后面的步骤。 */
  private async step(sessionId: string, what: string, run: () => Promise<void>): Promise<void> {
    try {
      await run()
    } catch (error) {
      this.deps.log?.(`[orkest] 释放会话 ${sessionId} 的「${what}」失败：${String(error)}`)
    }
  }

  /** 释放全部会话：并行，总时长有上限（F033 FR-012，缺省 3 秒；超限记日志、不再等待）。 */
  async releaseAll(): Promise<void> {
    const limit = this.deps.releaseAllTimeoutMs ?? RELEASE_ALL_TIMEOUT_MS
    if (!await withinBudget(Promise.allSettled(Array.from(this.agents.keys(), sessionId => this.release(sessionId))), limit)) this.deps.log?.(`[orkest] releaseAll 超时（${limit}ms）：仍有会话未释放完，不再等待`)
  }

  /** 供 Agent face 在事件到达时回调（审批登记、广播，以及补记 CLI 侧会话 id）。 */
  handleEvent(sessionId: string, event: ExecutorEvent): void {
    this.hub.publish(sessionId, event)
    this.hostTools.observe(sessionId, event)
    if (event.kind === 'status' && typeof event.sessionId === 'string' && event.sessionId.length > 0) {
      // DR-001 的 `cli_session_id` 是重启接管 resume 的唯一来源；适配器一旦在 status
      // 事件里报出它，就补记进所有权记录——只在受理时记一次会漏掉 claude 这种「id 后到」的族。
      void rememberCliSession(this.deps, this.now, sessionId, event.sessionId)
    }
    // `input_request` 同样需要被结算：发出去却无人能应答的请求会让 CLI 一直挂着
    // 等回答（检视 F002-CODE-011）。但**已经被适配器自动结算的提问不能登记**——
    // 登记了就成了「点了也没用的假待办」（检视 F002-CODE-016）。
    if (event.kind !== 'approval_request' && event.kind !== 'input_request') return
    if (event.kind === 'input_request' && event.answerable === false) return
    const session = this.executorSessions.get(sessionId)
    if (session === undefined) return
    this.pending.remember(sessionId, event.requestId, session)
  }

  /**
   * 彻底拆掉一个会话在本层留下的全部痕迹（注销 agent + 清三张表 + 清回放缓冲）。
   *
   * 回滚与释放都走它：少清一张表就会留下「已经没有进程、却还报可达」的僵尸条目，
   * 重试同一个 sessionId 时还会撞上它（检视 F002-CODE-006 的 R2 复核）。
   * @param sessionId - dsh session id。
   */
  private async forget(sessionId: string): Promise<void> {
    this.agents.delete(sessionId)
    this.executorSessions.delete(sessionId)
    this.hub.forget(sessionId)
    this.pending.forgetSession(sessionId)
    this.hostTools.forget(sessionId)
    await this.detach(sessionId)
  }

  /** 调用 dsh 的注销函数并丢弃它（幂等）。 */
  private async detach(sessionId: string): Promise<void> {
    const dispose = this.agentDisposers.get(sessionId)
    if (dispose === undefined) return
    this.agentDisposers.delete(sessionId)
    await dispose()
  }
}
