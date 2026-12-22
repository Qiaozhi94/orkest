/**
 * `ctx.orkestExecutors` / `ctx.orkestRuntimes` 两个 Cordis 服务的实现：把服务面转发给注册表与运行时信息。
 *
 * 从 `index.ts` 拆出（文件规模硬上限 350 行，F005 T030 / T031 加入宿主工具入口后超限）。装配仍在 `index.ts` 的 `apply`。
 */

import { Context, Service } from '@deepseek-ai/cordis'
import type {
  AdapterProbe,
  CodexLoginReply,
  CodexLoginRequest,
  RuntimeLiveFacts,
  ApprovalTier,
  EventStreamOptions,
  ExecutorEvent,
  ExecutorId,
  ExecutorService,
  HostToolRegistration,
  HostToolsAvailability,
  ModelEffortsRefresh,
  OrkestAdmissionService,
  ResolvedCapabilities,
  RuntimeInfo,
  RuntimeReadOptions,
  RuntimeService,
  SealedRunOutcome,
  SealedRunRequest,
  TakeoverOptions,
} from '@qiaozhi/orkest-contracts'

import type { ExecutorRegistry } from './registry.ts'
import type { RuntimeInfoProvider } from './runtime.ts'
import type { ExecutorAdapter } from './types.ts'

/** 适配器注册面：`ExecutorService` 的子集扩展（F003 只用父接口的成员）。 */
export interface ExecutorServiceHost extends ExecutorService {
  accountChanged(executorId: string): void
  /** F055：安装/卸载 Core 统一准入服务。 */
  setAdmission?(service: OrkestAdmissionService | undefined, options?: { readonly required?: boolean }): void
  /** 适配器插件在 `apply` 里注册自己；返回注销函数。 */
  register(adapter: ExecutorAdapter): () => void
  /** 重新探测某个适配器的能力位。 */
  refresh(executorId: ExecutorId): Promise<ResolvedCapabilities | undefined>
}

/** `ctx.orkestExecutors` 的实现：把服务面转发给注册表。 */
export class ExecutorServiceFacade extends Service implements ExecutorServiceHost {
  private readonly registry: ExecutorRegistry
  private readonly claimFailure: (sessionId: string) => { readonly reason: string } | undefined
  private readonly notifyAccountChange: (executorId: string) => void

  /**
   * @param ctx - 宿主上下文。
   * @param registry - 已装配的执行器注册表。
   * @param claimFailure - F036：启动接管失败事实的查询（与启动 claim 同一个 OwnedSessionStore 的进程内状态）；缺省视为没有失败。
   */
  constructor(ctx: Context, registry: ExecutorRegistry, claimFailure: (sessionId: string) => { readonly reason: string } | undefined = () => undefined, notifyAccountChange: (executorId: string) => void = () => undefined) {
    super(ctx, 'orkestExecutors')
    this.registry = registry
    this.claimFailure = claimFailure
    this.notifyAccountChange = notifyAccountChange
  }

  accountChanged(executorId: string): void { this.notifyAccountChange(executorId) }

  setAdmission(service: OrkestAdmissionService | undefined, options?: { readonly required?: boolean }): void {
    this.registry.setAdmission(service, options)
  }

  supportsManagedAuthReceipt(executorId: ExecutorId): boolean {
    return typeof this.registry.adapter(executorId)?.codexLogin === 'function'
  }

  async codexLogin(request: CodexLoginRequest, requester: string, signal?: AbortSignal): Promise<CodexLoginReply> {
    const registration = this.registry.adapter(request.executorId)
    if (registration?.codexLogin === undefined) return { kind: 'failed', reason: '额外 Codex 账号未登记或已移除' }
    return registration.codexLogin(request, requester, signal)
  }

  /** @returns 注销函数。 @param adapter - 适配器实例。 */
  register(adapter: ExecutorAdapter): () => void {
    return this.registry.register(adapter)
  }

  /** @returns 合并后的能力位。 @param executorId - 适配器 id。 */
  refresh(executorId: ExecutorId): Promise<ResolvedCapabilities | undefined> {
    return this.registry.refresh(executorId)
  }

  /** @returns 适配器与生效能力。 @param options - `refreshIds` 只重探其中的执行器（F050）。 */
  list(options?: { readonly refreshIds?: readonly ExecutorId[] }): ReturnType<ExecutorRegistry['list']> {
    return this.registry.list(options)
  }

  /** @returns 单个能力位。 @param executorId - 适配器 id。 @param id - 能力位。 */
  capability(executorId: ExecutorId, id: Parameters<ExecutorRegistry['capability']>[1]): Promise<boolean | undefined> {
    return Promise.resolve(this.registry.capability(executorId, id))
  }

  /** @returns 受理回执。 @param request - 起执行请求。 */
  start(request: Parameters<ExecutorRegistry['start']>[0]): ReturnType<ExecutorRegistry['start']> {
    return this.registry.start(request)
  }

  /** @returns 受理回执。 @param request - 续派请求。 */
  continue(request: Parameters<ExecutorRegistry['continue']>[0]): ReturnType<ExecutorRegistry['continue']> {
    return this.registry.continue(request)
  }

  /** @param request - 引导追加请求。 */
  steer(request: Parameters<ExecutorRegistry['steer']>[0]): Promise<void> {
    return this.registry.steer(request)
  }

  /** @param request - 停止请求。 */
  stop(request: Parameters<ExecutorRegistry['stop']>[0]): Promise<void> {
    return this.registry.stop(request)
  }

  /** @param response - 审批应答。 */
  approve(response: Parameters<ExecutorRegistry['approve']>[0]): Promise<void> {
    return this.registry.approve(response)
  }

  /** @param answer - 对提问的作答 / 跳过（F008 IR-003）。 */
  answerInput(answer: Parameters<ExecutorRegistry['answerInput']>[0]): Promise<void> {
    return this.registry.answerInput(answer)
  }

  /**
   * @param sessionId - 目标会话。
   * @param opts - 接管选项（F018 IR-004）：`approvalTier` 透传到拉起进程那一步（同实例复活与跨实例接管两条分支）。
   */
  takeover(sessionId: string, opts?: TakeoverOptions): Promise<void> {
    return this.registry.takeover(sessionId, opts)
  }

  /** @returns 事件流。 @param sessionId - 目标会话。 */
  events(sessionId: string, options?: EventStreamOptions): AsyncIterable<ExecutorEvent> {
    return this.registry.events(sessionId, options)
  }

  /** @returns 会话是否可达。 @param sessionId - 目标会话。 */
  sessionAlive(sessionId: string): Promise<boolean> {
    return this.registry.sessionAlive(sessionId)
  }

  /** F043：回收存活进程（只结束进程、不释放会话，#45）；自己取会话闸。 @param sessionId - 目标会话。 */
  recycle(sessionId: string): Promise<'recycled' | 'skipped' | 'unsupported' | 'failed'> {
    return this.registry.recycleSession(sessionId)
  }

  /** F018：当前存活进程的启动审批档；进程不在返回 undefined。 @param sessionId - 目标会话。 */
  sessionLaunchTier(sessionId: string): Promise<ApprovalTier | undefined> {
    return this.registry.sessionLaunchTier(sessionId)
  }

  /** F036 FR-002：启动接管的最终失败事实；没有或已清除返回 undefined。 @param sessionId - 目标会话。 */
  async startupClaimFailure(sessionId: string): Promise<{ readonly reason: string } | undefined> {
    return this.claimFailure(sessionId)
  }

  /**
   * F040 IR-001：重新读取某执行器的深度目录（`model` 缺省 = 全部）。适配器未注册 / 不维护深度目录 / 抛错 → `failed` 带原因，
   * 不抛（界面只显示一行原因）。
   */
  async refreshModelEfforts(executorId: ExecutorId, model?: string): Promise<ModelEffortsRefresh> {
    const adapter = this.registry.adapter(executorId)
    if (adapter === undefined) return { status: 'failed', read: 0, failed: 0, reason: `未注册的执行器：${executorId}` }
    if (adapter.refreshModelEfforts === undefined) return { status: 'failed', read: 0, failed: 0, reason: `${executorId} 不维护深度目录` }
    try {
      return await adapter.refreshModelEfforts(model)
    } catch (error) {
      return { status: 'failed', read: 0, failed: 0, reason: error instanceof Error ? error.message : String(error) }
    }
  }

  /** 宿主工具的服务级登记（F005 T030）。 */
  setHostTools(registration: HostToolRegistration | null): void {
    this.registry.setHostTools(registration)
  }

  /** 该会话当前进程的宿主工具（F005 T030）。 */
  hostToolsOf(sessionId: string): HostToolsAvailability | undefined {
    return this.registry.hostToolsOf(sessionId)
  }

  /** 一次性封闭执行（F005 T031）。 */
  runSealed(request: SealedRunRequest): Promise<SealedRunOutcome> {
    return this.registry.runSealed(request)
  }

  /** 释放全部会话（插件卸载路径）。 */
  releaseAll(): Promise<void> {
    return this.registry.releaseAll()
  }
}

/** `ctx.orkestRuntimes` 的实现。 */
export class RuntimeServiceFacade extends Service implements RuntimeService {
  private readonly provider: RuntimeInfoProvider

  /**
   * @param ctx - 宿主上下文。
   * @param provider - 运行时信息提供者。
   */
  constructor(ctx: Context, provider: RuntimeInfoProvider) {
    super(ctx, 'orkestRuntimes')
    this.provider = provider
  }

  /** @returns 本机运行时信息。 */
  local(options?: RuntimeReadOptions): Promise<RuntimeInfo> {
    return this.provider.local(options)
  }

  /** @returns 不探测的实时事实（成员进程、工具观测）。 */
  live(): ReadonlyMap<ExecutorId, RuntimeLiveFacts> {
    return this.provider.live()
  }

  /** F014 design §5：实时事实变化时回调。 @param listener - 回调。 @returns 退订函数。 */
  subscribe(listener: (executorId?: string) => void): () => void {
    return this.provider.subscribe(listener)
  }

  /** @returns 单个适配器的探测。 @param executorId - 适配器 id。 */
  probe(executorId: ExecutorId): Promise<AdapterProbe> {
    return this.provider.probe(executorId)
  }
}
