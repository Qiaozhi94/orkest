/** 执行器注册表与执行入口（F002、F054）。 */

import {
  DEFAULT_APPROVAL_TIER,
  ExecutorServiceError,
  acceptedExecution,
  type AdapterProbe,
  type ApprovalResponse,
  type CapabilityBits,
  type ContinueExecutionRequest,
  type EventStreamOptions,
  type ExecutionAccepted,
  type ApprovalTier,
  type ExecutorEvent,
  type ExecutorId,
  type HostToolRegistration,
  type HostToolsAvailability,
  type InputAnswer,
  type ObservedTools,
  type SealedRunOutcome,
  type SealedRunRequest,
  type ResolvedCapabilities,
  type StartExecutionRequest,
  type SteerRequest,
  type StopRequest,
  type TakeoverOptions,
} from '@qiaozhi/orkest-contracts'

import { AdapterRegistry } from './adapter-registry.ts'
import { requireResume } from './takeover-capability.ts'
import type { BoundedProbe } from './adapter-registry.ts'
import type { ExecutorAgent, SessionAppendLike } from './agent.ts'
import { SessionEventHub } from './events.ts'
import { HostToolRouter } from './host-tool-router.ts'
import { runSealed } from './sealed-run.ts'
import { IdempotencyGate, fingerprintOf } from './idempotency.ts'
import { createReviver } from './member-revive.ts'
import { SessionGate, reviveDepsOf, reviveIfExited, type ReviveIfExitedDeps } from './session-gate.ts'
import { MemberMarks } from './member-mark.ts'
import { ObservedToolsBook } from './observed-tools.ts'
import { requireTurnOverride } from './turn-override.ts'
import { recycleInGate, recycleSession, type RecycleDeps, type RecycleResult } from './recycle.ts'
import { checkPrivateContinuation } from './codex-continuation.ts'
import { idleFactsOf, type IdleMemberFacts } from './idle-recycler.ts'
import { PendingRequests, deliverInputAnswer } from './pending-requests.ts'
import { SessionLifecycle } from './session-lifecycle.ts'
import type { RegistryDeps } from './stored-session.ts'
import { openForTakeover, type TakeoverRecord } from './takeover-open.ts'
import type { ExecutorTelemetry } from './telemetry.ts'
import type { ExecutorAdapter, ExecutorSession, TurnOverrides } from './types.ts'

export type { RegistryDeps, StoredSessionBinder, StoredSessionHandleLike } from './stored-session.ts'
export { DISPOSE_TIMEOUT_MS, RELEASE_ALL_TIMEOUT_MS } from './budget.ts'

/** 服务实现（可序列化入参 / 返回，为远程 runner 预留）。 */
export class ExecutorRegistry {
  /** 适配器登记与能力探测。 */
  private readonly adapters: AdapterRegistry
  /** 会话表与生命周期（起 / 接 / 放）。 */
  private readonly lifecycle: SessionLifecycle
  /** 待应答的审批 / 提问（按「会话 + 原生 requestId」路由）。 */
  private readonly pending = new PendingRequests()
  /** 幂等闸（start / continue 各自一个命名空间）。 */
  private readonly gate = new IdempotencyGate()
  private readonly hub: SessionEventHub
  /** 宿主工具路由（F005 T030）：服务级登记、按会话盖章、可用性缓存。 */
  private readonly hostTools: HostToolRouter
  private readonly deps: RegistryDeps
  private readonly now: () => number
  private readonly newId: () => string
  /** 成员进程退出后的原地复活（BUG-20260929011）；`opts` 带本次交付的审批档（F018）。 */
  private readonly revive: (sessionId: string, opts?: TakeoverOptions) => Promise<void>
  /** F014 T010：按会话的串行闸（回收、复活、续派）与闸内复活的依赖。 */
  private readonly sessionGate = new SessionGate()
  readonly memberMarks = new MemberMarks() // F014 T014：成员进程标记（拉起时签发，内存读数按它找进程）
  private readonly toolBook = new ObservedToolsBook() // F014 T015：按执行器的工具观测
  private readonly reviveDeps: ReviveIfExitedDeps
  private seq = 0

  /**
   * @param deps - dsh 侧依赖与存储。
   */
  constructor(deps: RegistryDeps) {
    this.deps = deps
    this.adapters = new AdapterRegistry(deps.log, deps.probeTimeoutMs === undefined ? {} : { probeTimeoutMs: deps.probeTimeoutMs })
    // 回放缓冲截断＝有事件没能回放给晚到的订阅者，必须留痕（检视 F002-CODE-001）。
    this.hub = new SessionEventHub({
      onPublish: (id, event) => { this.toolBook.observe(this.lifecycle.executorOf(id), id, event); if (event.kind === 'status' || event.kind === 'turn_completed' || event.kind === 'error') deps.onMemberActivity?.() }, // F014 T015 / T019
      onTruncate: sessionId => {
        deps.log?.(`[orkest] 会话 ${sessionId} 的事件回放缓冲已截断：订阅过晚的消费方会看不到最早的事件`)
      },
    })
    this.now = deps.now ?? (() => Date.now())
    this.newId = deps.newId ?? (() => `exec-${globalThis.crypto.randomUUID()}`)
    this.hostTools = new HostToolRouter(deps.log)
    this.lifecycle = new SessionLifecycle({
      hostTools: this.hostTools, memberMarks: this.memberMarks, deps, adapters: this.adapters, hub: this.hub, pending: this.pending, now: this.now,
      nextExecutionId: () => this.nextExecutionId(),
      routeFollowup: (id, message, overrides, executionId) => this.followupUnderGate(id, message, overrides, executionId, true),
    })
    this.revive = createReviver({
      record: sessionId => deps.store.get(sessionId),
      open: (record, opts) => this.openForTakeover(record, opts),
      abandoned: sessionId => { this.abandonHostTools(sessionId) },
      swap: (sessionId, opened) => { this.lifecycle.revive(sessionId, opened) },
      ...(deps.log === undefined ? {} : { log: deps.log }),
    })
    this.reviveDeps = reviveDepsOf(this.lifecycle, id => requireResume(id, { executorOf: e => this.lifecycle.executorOf(e), store: this.deps.store, capability: (e, c) => this.adapters.capability(e, c) }), (id, opts) => this.revive(id, opts), deps.log)
  }

  /** 注册一个适配器；返回注销函数。注册即异步探测一次（失败不阻塞注册）。 */
  register(adapter: ExecutorAdapter): () => void {
    return this.adapters.register(adapter)
  }

  /** 重新探测并缓存合并后的能力位。 */
  refresh(executorId: ExecutorId): Promise<ResolvedCapabilities | undefined> {
    return this.adapters.refresh(executorId)
  }

  /** 列出适配器与生效能力；`sealed` = 实现了封闭执行入口（F007 FR-011）。`refreshIds` 只重探其中的执行器（F050 T020）。 */
  list(options?: { readonly refreshIds?: readonly ExecutorId[] }): Promise<readonly { descriptor: ExecutorAdapter['descriptor']; capabilities: ResolvedCapabilities; sealed: boolean }[]> { return this.adapters.list(options) }

  /** 注册集合或描述符变化时回调（F050 T019）；返回退订函数。 */
  onChange(listener: () => void): () => void { return this.adapters.onChange(listener) }

  /** 单个能力位（置灰用）；未知适配器返回 `undefined`。 */
  capability(executorId: ExecutorId, id: keyof CapabilityBits): boolean | undefined {
    return this.adapters.capability(executorId, id)
  }

  /** 探测结果（供运行时信息服务使用）。 */
  probeOf(executorId: ExecutorId): Promise<AdapterProbe | undefined> {
    return this.adapters.probeOf(executorId)
  }

  /** 有上限的探测等待（F033 FR-016）：区分「拿到结论」与「此刻未知」，供运行时信息服务使用。 */
  probeBounded(executorId: ExecutorId, options?: { readonly force?: boolean }): Promise<BoundedProbe | undefined> {
    return this.adapters.probeBounded(executorId, options)
  }

  /** 适配器列表（运行时信息服务遍历用）。 */
  adapterIds(): readonly ExecutorId[] {
    return this.adapters.ids()
  }

  /** 取适配器实例（运行时信息服务取 `runtimeInfo` 用）。 */
  adapter(executorId: ExecutorId): ExecutorAdapter | undefined { return this.adapters.adapter(executorId) }

  /** F050-CODE-006：适配器实例号（同一对象重新登记不变）。 */
  instanceOf(executorId: ExecutorId): number | undefined { return this.adapters.instanceOf(executorId) }

  /** 服务级登记宿主工具；`null` 清除（design §4、DQ-024）。已拉起的进程保持拉起时的工具。 */
  setHostTools(registration: HostToolRegistration | null): void {
    this.hostTools.set(registration)
  }

  /** 该会话当前进程的宿主工具：拉起即返回声明值，收到报告后为确认值；不在手里或声明不了 → undefined。 */
  hostToolsOf(sessionId: string): HostToolsAvailability | undefined {
    return this.hostTools.of(sessionId)
  }

  /** 接管 / 复活时拉起进程（两条接管分支在这里汇合；档位与宿主工具的规则见 `takeover-open.ts`）。 */
  openForTakeover(record: TakeoverRecord, opts?: TakeoverOptions): Promise<ExecutorSession> {
    return openForTakeover({ adapter: id => this.adapter(id), hostTools: this.hostTools, deps: this.deps, now: this.now, memberMarks: this.memberMarks }, record, opts)
  }

  /** 接管失败（open / 挂载抛错）时清掉该会话的路由状态：进程已不在手里（F005-CODE-015）。 */
  abandonHostTools(sessionId: string): void {
    this.hostTools.forget(sessionId)
  }

  /** 一次性封闭执行（F005 T031）：独立于 start / continue，不建会话、不登记所有权。 */
  runSealed(request: SealedRunRequest): Promise<SealedRunOutcome> {
    return runSealed(this.adapter(request.executorId), request, this.deps.log)
  }

  private nextExecutionId(): string {
    this.seq += 1
    return this.newId()
  }

  /** 新起一次执行：返回受理回执；轮次终态只由事件给出（AC-014）。 */
  async start(request: StartExecutionRequest): Promise<ExecutionAccepted> {
    return this.gate.run('start', request.idempotencyKey, fingerprintOf(request), () => this.lifecycle.start(request))
  }

  /** 同一会话续派一轮（F002-CODE-004：按轮覆盖必须被消费或被拒绝）。 */
  async continue(request: ContinueExecutionRequest): Promise<ExecutionAccepted> {
    this.requireAgent(request.sessionId)
    const executorId = this.lifecycle.executorOf(request.sessionId)
    const capabilityOf = (e: ExecutorId, c: keyof CapabilityBits) => this.capability(e, c)
    requireTurnOverride(capabilityOf, executorId, 'per_turn_model', request.model, '按轮指定模型')
    requireTurnOverride(capabilityOf, executorId, 'per_turn_effort', request.effort, '按轮指定思考深度')

    return this.gate.run('continue', request.idempotencyKey, fingerprintOf(request), async () => {
      const executionId = request.executionId ?? this.nextExecutionId()
      await this.followupUnderGate(request.sessionId, {
        id: `orkest-continue-${executionId}`,
        role: 'user',
        // F003 T037 ①：锚点 `source.rpcId = executionId`，Dispatch → 日志轮次只按它定位（DQ-006）。
        source: { kind: 'user', rpcId: executionId },
        content: [{ type: 'text', text: request.prompt }],
      }, {
        ...(request.model === undefined ? {} : { model: request.model }),
        ...(request.effort === undefined ? {} : { effort: request.effort }),
        // F018 IR-004：档位每轮都带（缺省 standard）；不受上面的能力闸约束，见 `TurnOverrides.approvalTier`。
        approvalTier: request.approvalTier ?? DEFAULT_APPROVAL_TIER,
      }, executionId, false)
      return acceptedExecution(request.sessionId, executionId)
    })
  }

  private followupUnderGate(id: string, message: unknown, overrides: TurnOverrides | undefined, executionId: string | undefined, direct: boolean): Promise<void> {
    return this.exclusive(id, async () => {
      try {
        await this.checkPrivateBinding(id)
        await reviveIfExited(this.reviveDeps, id, { approvalTier: overrides?.approvalTier ?? DEFAULT_APPROVAL_TIER })
      } catch (error) {
        if (direct) this.lifecycle.agent(id)?.rejectRoutedFollowup(error)
        throw error
      }
      await this.requireAgent(id).followupAndWait(message, overrides, executionId)
    })
  }

  private checkPrivateBinding(id: string): Promise<void> {
    return checkPrivateContinuation(id, {
      agent: this.lifecycle.agent(id), executorId: this.lifecycle.executorOf(id),
      record: sessionId => this.deps.store.get(sessionId), adapter: executorId => this.adapter(executorId),
      recycle: () => recycleInGate(this.recycleDeps(), id),
    })
  }

  /** F014 T010：在该会话的串行闸内执行（回收器用；闸不可重入，`fn` 里不得再调本会话的 `continue` / `takeover`）。 */
  exclusive<T>(sessionId: string, fn: () => Promise<T>): Promise<T> { return this.sessionGate.run(sessionId, fn) }

  /** F014 T012：空闲回收器读的成员事实与会话清单。 */
  idleFacts(sessionId: string): IdleMemberFacts | undefined { return idleFactsOf({ agent: id => this.lifecycle.agent(id), executorOf: id => this.lifecycle.executorOf(id), hasPending: (id, s) => this.pending.hasPending(id, s), capability: (e, c) => this.capability(e, c), lastActivityAt: id => this.hub.lastEventAt(id), recycling: id => this.hub.isRecycling(id) }, sessionId) }
  memberSessionIds(): readonly string[] { return this.lifecycle.sessionIds() }
  observedToolsOf(executorId: ExecutorId): ObservedTools | undefined { return this.toolBook.of(executorId) }
  recycleSession(sessionId: string): Promise<RecycleResult> { return recycleSession(this.recycleDeps(), sessionId) }

  private recycleDeps(): RecycleDeps {
    return {
      agent: id => this.lifecycle.agent(id), markRecycling: (id, on) => this.hub.markRecycling(id, on), exclusive: (id, fn) => this.exclusive(id, fn),
      stillIdle: id => { const facts = this.idleFacts(id); return facts?.idle === true && !facts.hasPending },
      isRecycling: id => this.hub.isRecycling(id), ...(this.deps.recycleWaitMs === undefined ? {} : { waitMs: this.deps.recycleWaitMs }), ...(this.deps.log === undefined ? {} : { log: this.deps.log }),
    }
  }

  /** 引导追加：同步与异步拒绝都抛回调用方（检视 F002-CODE-003）。 */
  async steer(request: SteerRequest): Promise<void> {
    const agent = this.requireAgent(request.sessionId)
    await agent.steerAndWait({
      id: `orkest-steer-${this.now()}`,
      role: 'user',
      source: { kind: 'user' },
      content: [{ type: 'text', text: request.message }],
    })
  }

  /** 停止当前轮（等适配器的权威结论）。 */
  async stop(request: StopRequest): Promise<void> {
    const agent = this.requireAgent(request.sessionId)
    await agent.stopAndWait({ kind: 'user' })
  }

  /** 回送审批决定；路由按「会话 + 原生 requestId」（F002-CODE-005：requestId 每进程自增、跨会话撞号），未知即结构化拒绝。 */
  async approve(response: ApprovalResponse): Promise<void> {
    const entry = this.pending.resolve(response)
    // F050 FR-005：成员进程已退出（含删除 agy 账号时结束进程）后，它挂着的审批随之失效——再应答也投不到新进程里。
    if (this.lifecycle.agent(entry.sessionId)?.alive !== true) throw this.pending.expire(entry)
    await entry.session.approve(response)
    this.pending.settle(entry)
  }

  /** F008 IR-003：回送对提问的作答 / 跳过（路由同审批；会话不支持作答即 `unsupported`）。 */
  answerInput(answer: InputAnswer): Promise<void> { return deliverInputAnswer(this.pending, answer) }

  /**
   * 进程内事件流（不假设跨进程推送；订阅晚了会先收到有界回放）。
   * @param sessionId - dsh session id。
   * @param options - 游标（断线重连带上最后处理过的 seq，避免重复消费）。
   */
  events(sessionId: string, options?: EventStreamOptions): AsyncIterable<ExecutorEvent> {
    return this.hub.subscribe(sessionId, options ?? {}).events
  }

  /** 只读可达性探测：不抢写所有权、不产生副作用（F003 的 staleness 判定用）。 */
  async sessionAlive(sessionId: string): Promise<boolean> {
    return this.lifecycle.agent(sessionId)?.alive === true
  }

  /** F018 design §5.5：存活进程的启动审批档（只读）；进程不在或记录读不出 → undefined（下次拉起按当时的档）。 */
  async sessionLaunchTier(sessionId: string): Promise<ApprovalTier | undefined> {
    if (this.lifecycle.agent(sessionId)?.alive !== true) return undefined
    const record = await this.deps.store.get(sessionId).catch(() => undefined)
    return record === undefined ? undefined : record.launch_approval_tier ?? DEFAULT_APPROVAL_TIER
  }

  /** 显式接管，若需拉起则携带本次审批档。 */
  async takeover(sessionId: string, opts?: TakeoverOptions): Promise<void> {
    return this.sessionGate.run(sessionId, async () => { // F014 T010：与回收、续派同一把闸
      await this.checkPrivateBinding(sessionId)
      await this.reviveDeps.requireResume(sessionId) // F008-DOC-031：先于 #19 复活
      // BUG-20260929011：本实例内进程已退出的会话原地复活——接管要先放写句柄，空档里 dsh 会自带恢复抢走它。
      // 闸把并发接管串行化：前一个已复活 / 接管完，本实例里进程已活，就没有可接管的（等同原先的合流，档位以先到者为准）。
      if (this.lifecycle.agent(sessionId)?.alive === true || await reviveIfExited(this.reviveDeps, sessionId, opts)) return
      if (this.deps.takeover === undefined) throw new ExecutorServiceError({ code: 'unsupported', message: '本进程没有配置接管入口（缺 sessionPersistence）' })
      await this.deps.takeover(sessionId, opts)
    })
  }

  /** 接管已有会话时装配 Agent，注册和事件泵由调用方控制。 */
  adopt(
    sessionId: string,
    session: SessionAppendLike,
    opened: ExecutorSession,
    telemetry?: ExecutorTelemetry,
    executionId: string = sessionId,
    model?: string,
    options: { readonly register?: boolean; readonly start?: boolean; readonly restored?: readonly unknown[] } = {},
  ): ExecutorAgent {
    return this.lifecycle.adopt(sessionId, session, opened, telemetry, executionId, model, options)
  }

  /** 接管完成（takeover 已注册）之后起事件泵：顺序反了会先于注册开始写会话。 */
  activate(sessionId: string): void { this.lifecycle.activate(sessionId) }

  /** 释放一个会话（插件卸载 / 进程退出）。 */
  async release(sessionId: string): Promise<void> { await this.lifecycle.release(sessionId) }

  /** 释放全部会话。 */
  async releaseAll(): Promise<void> { await this.lifecycle.releaseAll() }

  /** 供 Agent face 在事件到达时回调（审批登记、广播，以及补记 CLI 侧会话 id）。 */
  handleEvent(sessionId: string, event: ExecutorEvent): void { this.lifecycle.handleEvent(sessionId, event) }

  /** 会话必须已在 Orkest 执行器上注册，否则结构化拒绝。 */
  private requireAgent(sessionId: string): ExecutorAgent {
    const agent = this.lifecycle.agent(sessionId)
    if (agent === undefined) {
      throw new ExecutorServiceError({ code: 'unknown_session', message: `会话未在 Orkest 执行器上注册：${sessionId}` })
    }
    return agent
  }
}
