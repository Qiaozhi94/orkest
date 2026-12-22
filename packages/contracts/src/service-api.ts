/**
 * 执行器服务契约（spec IR-001 / design §4）。
 *
 * 入参与返回**全部可序列化**（为远程 runner 预留：不共享内存对象）。
 *
 * 关键形状约束（R-001 回灌第 2 条）：发起一轮的返回值只承诺「已受理 + executionId」，
 * **不得**承诺「返回即一轮结束」——opencode 的 `session/prompt` 是阻塞请求，zcode 的
 * `session/send` 立刻返回而轮次终态只由事件给出。终态一律以 `turn_completed` / `error`
 * 事件为准（AC-014）。
 */

import type { ApprovalTier, TakeoverOptions } from './approval.ts'
import type { AdapterProbe, ExecutorDescriptor } from './descriptor.ts'
import type { CapabilityId } from './descriptor.ts'
import type { ExecutorEvent, ExecutorId, ProtocolFamily } from './executor-events.ts'
import type { ExecutorFailure } from './failures.ts'
import type { HostToolService } from './host-tools.ts'
import type { ResolvedCapabilities } from './capabilities.ts'
import type { AdapterRuntimeInfo, EffectiveConfigItem, MemberProcessInfo, ModelEffortsRefresh, ObservedTools, RuntimeInfo } from './runtime-info.ts'
import type { CodexLoginReply, CodexLoginRequest } from './codex-login.ts'

/** 受理回执：只有这两个字段。 */
export interface ExecutionAccepted {
  readonly sessionId: string
  readonly executionId: string
}

/** 构造冻结的受理回执（服务实现与测试共用，避免各写一份键集合）。 */
export function acceptedExecution(sessionId: string, executionId: string): ExecutionAccepted {
  return Object.freeze({ sessionId, executionId })
}

/** 新起一次执行。 */
export interface StartExecutionRequest {
  readonly executorId: ExecutorId
  /** 工作目录：CLI 的工作区。 */
  readonly workspace: string
  readonly prompt: string
  /** 执行组合的其余三要素（模型 / 深度 / 配置）由调用方显式给定，不从历史推断。 */
  readonly model?: string
  readonly effort?: string
  readonly configId?: string
  /** 指定的 dsh session id；缺省由适配器生成。 */
  readonly sessionId?: string
  /** 幂等键：同一 key 重复 start 必须合并，不得起第二个进程。 */
  readonly idempotencyKey?: string
  /**
   * 调用方预分配的执行 id（F003 T037 ②）。给定时原样用作回执的 `executionId` 与会话日志里
   * 轮次锚点 `user/message.source.rpcId`——调用方在调用**之前**就把它落进自己的 operation intent，
   * 重启对账才能凭「日志里有没有这个锚点」判定是否已交付。缺省由服务生成。
   */
  readonly executionId?: string
  /**
   * 本次交付读到的任务审批档（F018 IR-004）：与 `takeover` 的 `opts`、`handing_off` intent 同一个值，中途不重读。
   * 缺省按 `standard`；进幂等指纹（同一幂等键配不同档位是调用方错误）。
   */
  readonly approvalTier?: ApprovalTier
  /**
   * F040 T031 / FR-011：调用方渲染提示时选定的宿主工具通道（`tool` / `text_block`）；只用于 start（续用取拉起进程的实际通道，
   * 不加期望值）。适配器在拉起计划定下后核对，不一致即 `incompatible_version`、不拉起。缺省 = 不核对（未登记宿主工具 / 旧调用方）。
   */
  readonly expectedHostToolChannel?: 'tool' | 'text_block'
  /** F055：Core 交付已取得准入占位时透传操作 ID，执行器共享层复用而不重复记账。 */
  readonly admissionOperationId?: string
}

/** 在同一会话里续派一轮。 */
export interface ContinueExecutionRequest {
  readonly sessionId: string
  readonly prompt: string
  readonly model?: string
  readonly effort?: string
  readonly idempotencyKey?: string
  /** 调用方预分配的执行 id（语义同 {@link StartExecutionRequest.executionId}）。 */
  readonly executionId?: string
  /** 本次交付读到的任务审批档（语义同 {@link StartExecutionRequest.approvalTier}）；Codex 逐轮下发。 */
  readonly approvalTier?: ApprovalTier
  /** F055：Core 交付已取得准入占位时透传操作 ID，执行器共享层复用而不重复记账。 */
  readonly admissionOperationId?: string
}

/** 运行中引导追加（不缓存：要么立即投递，要么立即拒绝）。 */
export interface SteerRequest {
  readonly sessionId: string
  readonly message: string
  /** F055：Core 引导已取得准入占位时透传操作 ID。 */
  readonly admissionOperationId?: string
}

/** 停止当前轮。 */
export interface StopRequest {
  readonly sessionId: string
}

/** 订阅观测流的选项。 */
export interface EventStreamOptions {
  /** 游标：只要 `seq` 大于它的事件（断线重连用）。 */
  readonly afterSeq?: number
}

/** 审批应答。 */
export interface ApprovalResponse {
  readonly requestId: string
  /**
   * 该请求所属的会话（可选，但**多会话下必须带**）。
   *
   * 原生 requestId 只在**一个 CLI 进程内**唯一（codex 是每进程自增），两个会话必然撞号。
   * 不带 sessionId 时服务只在全局唯一的情况下才敢推断，撞号时结构化拒绝而不是猜
   * （检视 F002-CODE-005）。
   */
  readonly sessionId?: string
  readonly decision: 'allow' | 'deny'
  /** 应答作用域；CLI 不支持时忽略。 */
  readonly scope?: 'once' | 'session'
  readonly reason?: string
}

/**
 * 对 agent 提问的作答（F008 IR-003）：`accept` 带每题答案，键是题目 `id`（= 问题原文，执行器按原文匹配）；
 * 单选 / 自由文本是字符串，多选是字符串数组。`decline` = 跳过这次提问（不带答案，该轮继续）。
 */
export interface InputAnswer {
  readonly requestId: string
  /** 该请求所属的会话（同 {@link ApprovalResponse.sessionId}：多会话下必须带）。 */
  readonly sessionId?: string
  readonly action: 'accept' | 'decline'
  readonly answers?: Readonly<Record<string, string | readonly string[]>>
}

/** 服务拒绝的结构化原因（与 `ExecutorFailure` 同族，但用于调用侧错误）。 */
export interface ServiceRejection {
  readonly code:
    | ExecutorFailure['class']
    | 'unsupported'
    | 'session_busy'
    | 'not_ready'
    | 'not_deliverable'
    | 'unknown_session'
    | 'config_deleted'
  readonly message: string
  readonly details?: unknown
}

/** 服务抛出的错误：带结构化 code，消费方不解析 message。 */
export class ExecutorServiceError extends Error {
  readonly code: ServiceRejection['code']
  readonly details?: unknown

  /**
   * @param rejection - 结构化拒绝原因。
   */
  constructor(rejection: ServiceRejection) {
    super(rejection.message)
    this.name = 'ExecutorServiceError'
    this.code = rejection.code
    this.details = rejection.details
  }

  /** 转成可序列化形状（跨进程返回时不带 Error 原型）。 */
  toRejection(): ServiceRejection {
    return { code: this.code, message: this.message, ...(this.details === undefined ? {} : { details: this.details }) }
  }
}

export function codexAccountRejection(executorId: string, reason: string): ExecutorServiceError {
  return new ExecutorServiceError({ code: 'not_ready', message: reason, details: { kind: 'codex_account_unavailable', executorId, reason } })
}

export function isCodexAccountRejection(error: unknown): error is ExecutorServiceError {
  return error instanceof ExecutorServiceError && error.code === 'not_ready'
    && (error.details as { kind?: unknown } | null | undefined)?.kind === 'codex_account_unavailable'
}

/** 注册表视图：声明 × 探测合并后的能力。 */
export interface ExecutorListing {
  readonly descriptor: Omit<ExecutorDescriptor, 'capabilities'> & { readonly protocolFamily: ProtocolFamily }
  readonly capabilities: ResolvedCapabilities
  /**
   * 适配器是否实现了封闭执行入口 `openSealed`（F007 FR-011 / IR-003）。只有为 true 的组合才能当协调载体；
   * 缺省按「没有」处理（F007 之前的列表不带它）。
   */
  readonly sealed?: boolean
}

/**
 * `ctx.orkestExecutors`（design §4）。
 *
 * 全部方法入参 / 返回可序列化；`events` 是唯一的长连接面，按会话订阅统一事件流。
 */
export interface ExecutorService extends HostToolService {
  /** 按执行器查询当前适配器能否签发受管登录回执。 */
  supportsManagedAuthReceipt?(executorId: ExecutorId): boolean
  codexLogin?(request: CodexLoginRequest, requester: string, signal?: AbortSignal): Promise<CodexLoginReply>
  /** 列出已注册的适配器与其生效能力。`refreshIds`（F050）：只重探其中的执行器，其余返回已缓存的生效能力、不探测；缺省全量。 */
  list(options?: { readonly refreshIds?: readonly ExecutorId[] }): Promise<readonly ExecutorListing[]>
  /** 查询单个能力位（消费方置灰用）。 */
  capability(executorId: ExecutorId, id: CapabilityId): Promise<boolean | undefined>
  /** 新起一次执行；返回受理回执，轮次终态只由事件给出。 */
  start(request: StartExecutionRequest): Promise<ExecutionAccepted>
  /** 同一会话续派一轮。 */
  continue(request: ContinueExecutionRequest): Promise<ExecutionAccepted>
  /** 引导追加；不可投递时立即结构化拒绝。 */
  steer(request: SteerRequest): Promise<void>
  /** 停止当前轮。 */
  stop(request: StopRequest): Promise<void>
  /** 回送审批决定。 */
  approve(response: ApprovalResponse): Promise<void>
  /**
   * 回送对 agent 提问的作答（F008 IR-003 / IR-004）。可选：旧实现缺省视为不支持；执行器会话不支持作答时结构化拒绝 `unsupported`。
   */
  answerInput?(answer: InputAnswer): Promise<void>
  /**
   * 重新读取某执行器的模型深度目录（F040 IR-001；`model` 缺省 = 全部）。可选：只有维护深度目录的执行器（OpenCode）实现，
   * 其余结论为 `failed`「该执行器不支持」。
   */
  refreshModelEfforts?(executorId: ExecutorId, model?: string): Promise<ModelEffortsRefresh>
  /**
   * 显式接管一个由 Orkest 拥有的会话。
   *
   * `opts.approvalTier`（F018 IR-004）：续派前的接管带本次交付的档位，拉起 / 复活进程时用它；只为对账 / 探测而接管时
   * 不带，按所有权记录的启动档（缺省 `standard`）。
   */
  takeover(sessionId: string, opts?: TakeoverOptions): Promise<void>
  /**
   * 观测流：按会话订阅统一事件（消费方按 `sessionId + seq` 去重）。
   *
   * 订阅会先收到本进程内的**有界回放**，所以断线重连要带 `afterSeq`（最后处理过的
   * seq），否则会重复收到已处理的事件；回放不完整时流里会先出现一条
   * `raw{sourceType:'orkest/replay-gap'}`，写明缺了哪一段（检视 F002-CODE-014）。
   */
  events(sessionId: string, options?: EventStreamOptions): AsyncIterable<ExecutorEvent>
  /** 轻量可达性探测（只读、无副作用；不得抢写所有权）。 */
  sessionAlive(sessionId: string): Promise<boolean>
  /**
   * F043（F043-DOC-016 / 022）：回收会话的存活进程——**只结束进程、不释放会话**（#19 / #45），之后经 `takeover` 原地复活。
   * 自己取会话闸：调用方不得在已持有该会话闸的路径里调用（#45「闸只在外层入口取」）。
   * `unsupported` = 适配器没有回收动词；`skipped` = 没有存活进程或成员正忙；`failed` = 进程没退出或动词出错。
   */
  recycle?(sessionId: string): Promise<'recycled' | 'skipped' | 'unsupported' | 'failed'>
  /**
   * F018 design §5.5：会话**当前存活进程**的启动审批档（所有权记录的 `launch_approval_tier`，旧记录缺省 `standard`）。
   * 只读、不抢写所有权；进程不在（未接管 / 已退出）返回 undefined——下次拉起本就按当时的档。可选：旧实现缺省视为不知道。
   */
  sessionLaunchTier?(sessionId: string): Promise<ApprovalTier | undefined>
  /**
   * F036 FR-002（design §4）：会话在本次宿主启动时的**启动接管最终失败**事实（冲突重试用尽、记录写失败、未知会话、整轮抛错等）。
   * 整轮因实例锁在另一个实例手里而跳过不计入（F033 的 `instance_locked` 呈现）；之后任一次取写句柄成功即清除，返回 undefined。
   * 只在进程内、只读。可选：旧实现缺省视为没有失败。
   */
  startupClaimFailure?(sessionId: string): Promise<{ readonly reason: string } | undefined>
}

/** {@link RuntimeService.live} 的一项。 */
export interface RuntimeLiveFacts {
  readonly codexAuthRevision?: number
  readonly memberProcesses?: readonly MemberProcessInfo[]
  readonly observedTools?: ObservedTools
  readonly effectiveConfig?: readonly EffectiveConfigItem[]
  readonly idleRecycleMinutes?: number
  /** F050：注册描述符上的显示名（agy 账号「agy（工作号）」）；不探测即可读，Core 据它发现改名。 */
  readonly displayName?: string
  /** F050-CODE-006：适配器实例号——同一适配器对象重新登记不变，换了对象（同 id 删后加回）即变；Core 据它区分改名与换代。 */
  readonly registration?: number
}

/** `ctx.orkestRuntimes`（design §4）。 */
export interface RuntimeService {
  /**
   * 本机运行时信息：机器 + 每个 adapter 的状态 / 版本 / 登录 / 额度 / 模型。
   * `force`（F014 FR-017「重新检查」）：跳过适配器侧的读数缓存（Claude 额度 60 秒缓存），并开一次新探测。
   * `executorIds`（F050）：只对其中的执行器取信息（`force` 只作用于它们），返回的 `adapters` 只含它们；缺省全量。
   */
  local(options?: RuntimeReadOptions): Promise<RuntimeInfo>
  /** F014：不探测、只读进程内的实时事实（成员进程、工具观测），按执行器。可选：旧实现缺省即只有探测时的值。 */
  live?(): ReadonlyMap<ExecutorId, RuntimeLiveFacts>
  /** F014 design §5「推送触发」：实时事实变化（成员进程状态迁移）时回调；返回退订函数。可选。 */
  subscribe?(listener: (executorId?: string) => void): () => void
  /** 单个 adapter 的探测结果（含每个能力位的可读原因）。 */
  probe(executorId: ExecutorId): Promise<AdapterProbe>
}

export interface RuntimeReadOptions {
  readonly force?: boolean
  readonly executorIds?: readonly ExecutorId[]
  /** In-process callback for a settled or partial observation from one registration. */
  readonly onAdapter?: (info: AdapterRuntimeInfo, listing: ExecutorListing) => void
}
