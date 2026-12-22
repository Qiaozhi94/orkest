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
  type OrkestAdmissionService,
  type SealedRunOutcome,
  type SealedRunRequest,
  type ResolvedCapabilities,
  type StartExecutionRequest,
  type SteerRequest,
  type StopRequest,
  type TakeoverOptions,
} from '@qiaozhi/orkest-contracts'

import { AdapterRegistry } from './adapter-registry.ts'
import { AdmissionGate } from './admission-gate.ts'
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
  private readonly sessionGate = new SessionGate()
  private readonly admission = new AdmissionGate()
  readonly memberMarks = new MemberMarks()
  private readonly toolBook = new ObservedToolsBook()
  private readonly reviveDeps: ReviveIfExitedDeps
  private seq = 0

  constructor(deps: RegistryDeps) {
    this.deps = deps
    this.adapters = new AdapterRegistry(deps.log, deps.probeTimeoutMs === undefined ? {} : { probeTimeoutMs: deps.probeTimeoutMs })
    this.hub = new SessionEventHub({
      onPublish: (id, event) => { this.toolBook.observe(this.lifecycle.executorOf(id), id, event); if (event.kind === 'status' || event.kind === 'turn_completed' || event.kind === 'error') deps.onMemberActivity?.() },
      onTruncate: sessionId => { deps.log?.(`[orkest] 会话 ${sessionId} 的事件回放缓冲已截断：订阅过晚的消费方会看不到最早的事件`) },
    })
    this.now = deps.now ?? (() => Date.now())
    this.newId = deps.newId ?? (() => `exec-${globalThis.crypto.randomUUID()}`)
    this.hostTools = new HostToolRouter(deps.log)
    this.lifecycle = new SessionLifecycle({
      hostTools: this.hostTools, memberMarks: this.memberMarks, deps, adapters: this.adapters, hub: this.hub, pending: this.pending, now: this.now,
      nextExecutionId: () => this.nextExecutionId(),
      routeFollowup: (id, message, overrides, executionId) => this.followupUnderGate(id, message, overrides, executionId, true),
      routeSteer: (id, message) => this.steerRouted(id, message),
      shouldRouteDirect: () => this.admission.active,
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
  register(adapter: ExecutorAdapter): () => void { return this.adapters.register(adapter) }
  refresh(executorId: ExecutorId): Promise<ResolvedCapabilities | undefined> { return this.adapters.refresh(executorId) }
  list(options?: { readonly refreshIds?: readonly ExecutorId[] }): Promise<readonly { descriptor: ExecutorAdapter['descriptor']; capabilities: ResolvedCapabilities; sealed: boolean }[]> { return this.adapters.list(options) }
  onChange(listener: () => void): () => void { return this.adapters.onChange(listener) }
  capability(executorId: ExecutorId, id: keyof CapabilityBits): boolean | undefined { return this.adapters.capability(executorId, id) }
  probeOf(executorId: ExecutorId): Promise<AdapterProbe | undefined> { return this.adapters.probeOf(executorId) }
  probeBounded(executorId: ExecutorId, options?: { readonly force?: boolean }): Promise<BoundedProbe | undefined> { return this.adapters.probeBounded(executorId, options) }
  adapterIds(): readonly ExecutorId[] { return this.adapters.ids() }
  adapter(executorId: ExecutorId): ExecutorAdapter | undefined { return this.adapters.adapter(executorId) }
  instanceOf(executorId: ExecutorId): number | undefined { return this.adapters.instanceOf(executorId) }
  setHostTools(registration: HostToolRegistration | null): void { this.hostTools.set(registration) }
  hostToolsOf(sessionId: string): HostToolsAvailability | undefined { return this.hostTools.of(sessionId) }
  openForTakeover(record: TakeoverRecord, opts?: TakeoverOptions): Promise<ExecutorSession> {
    return openForTakeover({ adapter: id => this.adapter(id), hostTools: this.hostTools, deps: this.deps, now: this.now, memberMarks: this.memberMarks }, record, opts)
  }
  abandonHostTools(sessionId: string): void { this.hostTools.forget(sessionId) }
  runSealed(request: SealedRunRequest): Promise<SealedRunOutcome> { return runSealed(this.adapter(request.executorId), request, this.deps.log) }
  private nextExecutionId(): string { this.seq += 1; return this.newId() }
  /** F055：安装或卸载 Core 统一准入服务（启动对账前注册，独立使用共享层时不设）。 */
  setAdmission(service: OrkestAdmissionService | undefined, options?: { readonly required?: boolean }): void { this.admission.set(service, options) }

  /** 新起一次执行：返回受理回执；轮次终态只由事件给出（AC-014）。 */
  async start(request: StartExecutionRequest): Promise<ExecutionAccepted> {
    return this.gate.run('start', request.idempotencyKey, fingerprintOf(request), () =>
      this.admission.withLease({
        executorId: request.executorId, ...(request.sessionId === undefined ? {} : { sessionId: request.sessionId }),
        ...(request.executionId === undefined ? {} : { executionId: request.executionId }), kind: 'dispatch',
        ...(request.admissionOperationId === undefined ? {} : { operationId: request.admissionOperationId }),
      }, lease => this.lifecycle.start(request, lease?.generation)))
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
        id: `orkest-continue-${executionId}`, role: 'user', source: { kind: 'user', rpcId: executionId }, content: [{ type: 'text', text: request.prompt }],
      }, {
        ...(request.model === undefined ? {} : { model: request.model }), ...(request.effort === undefined ? {} : { effort: request.effort }),
        approvalTier: request.approvalTier ?? DEFAULT_APPROVAL_TIER,
      }, executionId, false, request.admissionOperationId)
      return acceptedExecution(request.sessionId, executionId)
    })
  }

  private followupUnderGate(id: string, message: unknown, overrides: TurnOverrides | undefined, executionId: string | undefined, direct: boolean, operationId?: string): Promise<void> {
    return this.exclusive(id, async () => {
      const record = await this.deps.store.get(id).catch(() => undefined)
      const executorId = this.lifecycle.executorOf(id) ?? record?.executorId ?? ''
      const target = {
        executorId, sessionId: id, ...(executionId === undefined ? {} : { executionId }),
        kind: (direct ? 'direct_followup' : 'dispatch') as 'direct_followup' | 'dispatch',
        ...(operationId === undefined ? {} : { operationId }),
        ...(record?.lifecycle_generation === undefined ? {} : { generation: record.lifecycle_generation }),
      }
      const deliver = async (): Promise<void> => {
        await this.checkPrivateBinding(id)
        await reviveIfExited(this.reviveDeps, id, { approvalTier: overrides?.approvalTier ?? DEFAULT_APPROVAL_TIER })
        await this.requireAgent(id).followupAndWait(message, overrides, executionId)
      }
      try {
        if (direct) {
          await this.admission.withTurnLease(target, deliver, release => {
            const ag = this.lifecycle.agent(id)
            if (ag === undefined) { release(); return }
            void ag.whenIdle().then(release, release)
          })
        } else {
          await this.admission.withLease(target, deliver)
        }
      } catch (error) {
        if (direct) this.lifecycle.agent(id)?.rejectRoutedFollowup(error)
        throw error
      }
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
    const executorId = this.lifecycle.executorOf(request.sessionId) ?? ''
    await this.admission.withLease({
      executorId, sessionId: request.sessionId, kind: 'steer',
      ...(request.admissionOperationId === undefined ? {} : { operationId: request.admissionOperationId }),
    }, () => agent.steerAndWait({
      id: `orkest-steer-${this.now()}`, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: request.message }],
    }, { bypassRoute: true }))
  }

  private async steerRouted(sessionId: string, message: unknown): Promise<void> {
    const agent = this.requireAgent(sessionId)
    const record = await this.deps.store.get(sessionId).catch(() => undefined)
    const executorId = this.lifecycle.executorOf(sessionId) ?? record?.executorId ?? ''
    await this.admission.withTurnLease({
      executorId, sessionId, kind: 'direct_steer',
      ...(record?.lifecycle_generation === undefined ? {} : { generation: record.lifecycle_generation }),
    }, () => agent.steerAndWait(message, { bypassRoute: true }), release => {
      void agent.whenIdle().then(release, release)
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

  /** 显式接管，若需拉起则携带本次审批档；非只读接管经统一准入闸校验（F055）。 */
  async takeover(sessionId: string, opts?: TakeoverOptions): Promise<void> {
    return this.sessionGate.run(sessionId, async () => {
      const record = await this.deps.store.get(sessionId).catch(() => undefined)
      const executorId = this.lifecycle.executorOf(sessionId) ?? record?.executorId ?? ''
      await this.admission.withLease({
        executorId, sessionId, kind: opts?.readonlyForReconcile === true ? 'reconcile_readonly' : 'takeover_resume',
        ...(opts?.admissionOperationId === undefined ? {} : { operationId: opts.admissionOperationId }),
        ...(record?.lifecycle_generation === undefined ? {} : { generation: record.lifecycle_generation }),
      }, async () => {
        if (opts?.readonlyForReconcile !== true) await this.checkPrivateBinding(sessionId)
        await this.reviveDeps.requireResume(sessionId)
        if (this.lifecycle.agent(sessionId)?.alive === true || await reviveIfExited(this.reviveDeps, sessionId, opts)) return
        if (this.deps.takeover === undefined) throw new ExecutorServiceError({ code: 'unsupported', message: '本进程没有配置接管入口（缺 sessionPersistence）' })
        await this.deps.takeover(sessionId, opts)
      })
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
