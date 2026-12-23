/**
 * Core 装配层（`wiring.ts`）的宿主依赖与门面类型——单列出来，装配文件只放逻辑（文件行数上限）。
 */
import type { ApprovalTier, CodexLoginReply, CodexLoginRequest, EvidenceDeclaredEvent, ExecutorService, ModelEffortsRefresh, OutputsDeclaredEvent, RuntimeService } from '@qiaozhi/orkest-contracts'
import type { RuntimeView } from '@qiaozhi/orkest-core-domain'
import type { CoreStore, OperationLog } from '@qiaozhi/orkest-core-storage'

import type { ScratchPort } from './scratch-port.ts'
import type { ActionInboxEntry } from './action-inbox.ts'

import type { CoreFacts } from './core-facts.ts'
import type { ApprovalPolicyService } from './approval-policy.ts'
import type { ApprovalTrace, ApprovalTraceScope } from './approval-trace.ts'
import type { CapabilityReads } from './capability-reads.ts'
import type { CoordinatorService } from './coordinator.ts'
import type { NativeCarrier } from './coordinator-call.ts'
import type { DispatchService } from './dispatch.ts'
import type { CliLifecycleService } from './cli-lifecycle-service.ts'
import type { ModelRecommendService } from './model-recommend-service.ts'
import type { LifecycleService } from './lifecycle-service.ts'
import type { ComboFactsOptions, ComboFactsRead } from './dispatch-types.ts'
import type { PolicyRegistry } from './policies.ts'
import type { ProjectionService } from './projection.ts'
import type { RoomService } from './rooms.ts'
import type { TaskService } from './tasks.ts'
import type { ComboOption, ExecutionStreamItem, ExecutorStatus, Rejection, RoomFollowFrame, RoomFollowSource, RoomPage, RoomView, StartOptions } from './types.ts'
import type { SnapshotBackend } from './workspace-backend.ts'
import type { AttachmentsLike } from './workspace-capture.ts'
import type { WorkspaceReader } from './workspace-read.ts'
import type { ProjectFiles } from './project-files.ts'
import type { ProjectService } from './project-service.ts'
import type { ProjectGitService } from './project-git.ts'
import type { GitRunner } from '@qiaozhi/orkest-workspace-snapshot'

/** BUG-20261121001：读执行器 / 组合时是否沿用最近一次探测结论（不起新探测）。 */
export interface ProbeReuse {
  readonly reuseLast?: boolean
}

export interface CoreHost {
  readonly verifyFindingBrief?: NonNullable<import('./dispatch-types.ts').DispatchDeps['verifyFindingBrief']>
  readonly store: CoreStore
  readonly operations: OperationLog
  readonly executors: ExecutorService
  readonly runtimes: Pick<RuntimeService, 'local' | 'live' | 'subscribe'>
  /** F014：快照对象库根（缺省 `<DSH_HOME>/orkest/workspace-snapshots`；测试用）。 */
  readonly snapshotRoot?: string
  /** `signal`：调用方取消（能力读接口透传，F016-CODE-042）；读之前与读之后检查。 */
  readonly readSessionEvents: (sessionId: string, signal?: AbortSignal) => Promise<readonly unknown[]>
  /** F038（IR-004）：只读取 dsh 原生会话创建时间（生产：`sessionPersistence` 只读打开取日志头）；缺省则一律缺值。 */
  readonly readNativeCreatedAt?: (sessionId: string) => Promise<number | undefined>
  /** 订阅 Core 存储的变更（生产：`domain/changed` 且 domain = orkest_core）；返回退订函数。 */
  readonly subscribeChanges: (listener: () => void) => () => void
  /** 启动时的全局工作目录（配置 `workspace`，缺省 dsh 进程的当前目录）。 */
  readonly fallbackWorkspace: string
  /** F043：草稿目录端口（必填，漏接线即编译失败）。 */
  readonly scratch: ScratchPort
  readonly now?: () => string
  /** staleness 扫描间隔（毫秒，缺省 15 秒；测试用）。 */
  readonly stalenessScanMs?: number
  /** F005：dsh 原生协调载体（`ctx.llm` 的适配）；缺失 → 解析到原生的协调调用落 failed(llm_unavailable)。 */
  readonly llm?: NativeCarrier
  /** F005：`Config.coordinator.defaultCarrier`。 */
  readonly defaultCarrier?: () => string | undefined
  /** F013：`Config.tasks.keyPrefix`（新建任务 / 转成任务在编号链内现读）。 */
  readonly keyPrefix?: () => string
  /** F013 IR-002：`coreFacts()` 的数据（插件入口现取配置与宿主信息；缺省 = 读不到）。 */
  readonly coreFacts?: () => CoreFacts
  /** F013（#49）：`Config.approval.defaultTier`（只给新建任务 / 新建独立会话、请求不带档时用）。 */
  readonly defaultTier?: () => ApprovalTier
  /** 启动窗口（毫秒，缺省 3 秒；测试用）。 */
  readonly startWindowMs?: number
  /** F005：探测结论的有效期（毫秒，缺省 30 秒；测试用）。 */
  readonly comboFactsTtlMs?: number
  /** F033 FR-016：一次探测（全部执行器）的总上限（毫秒，缺省 25 秒；测试用）。 */
  readonly probeTotalTimeoutMs?: number
  /** F033 FR-010：宿主是否已开始关停（启动途中关停则 startDispatch 跳过其后的写存储步骤）。 */
  readonly isClosed?: () => boolean
  /** F033 FR-010：关闭时等待在途工作的上限（毫秒，缺省 1500，见 close-budget.ts；测试用）。 */
  readonly closeWaitMs?: number
  /** F016：`dispatch.policy` 登记表与行为可用性（插件入口建好、与 `orkestPolicies` 服务共用）。 */
  readonly policies?: PolicyRegistry
  /** F015：工作区快照后端（宿主没有 subprocess 时 undefined → 快照按 git_unavailable 跳过）。 */
  readonly snapshotBackend?: () => SnapshotBackend | undefined
  /** F042：项目面只读 git 读取用的 runner（经 `ctx.subprocess`；宿主没有 subprocess 时 undefined → `git_unavailable`）。 */
  readonly gitRunner?: () => GitRunner | undefined
  /** F015：dsh `attachments`（可选；覆盖范围外交付件的落存）。 */
  readonly attachments?: () => AttachmentsLike | undefined
  /** F015：交付件结算落盘后发 `orkest/outputs-declared`。 */
  readonly emitOutputsDeclared?: (event: OutputsDeclaredEvent) => void
  /** F016 T007：执行终态、受理处理完后发 `orkest/evidence-declared`。 */
  readonly emitEvidenceDeclared?: (event: EvidenceDeclaredEvent) => void
  /** F055-CODE-001：由宿主身份与设置命名空间可写性派生的运行时权限上限。 */
  readonly resolveRuntimeAccessMode?: () => import('./cli-permissions.ts').RuntimeAccessMode
  /** F055-CODE-002/003/005：宿主设置、子进程与 loader 服务桥接（可选）。 */
  readonly cliHost?: import('./cli-host-bridge.ts').CliHostServices
}

export interface CoreFacade {
  readonly summarizeTitle?: (scope: 'task' | 'room', id: string, source: string) => Promise<void>
  readonly tasks: TaskService
  readonly rooms: RoomService
  readonly dispatch: DispatchService
  /** F005：推荐的确认 / 拒绝与协调调用（`ctx.orkestCoordinator`）。 */
  readonly coordinator: CoordinatorService
  readonly projection: ProjectionService
  /** F018：审批档 / 红线 / 本项目规则的读写（`orkestPolicy`）。 */
  readonly policy: ApprovalPolicyService
  /** F015：工作区快照的只读接口（`orkestWorkspace`）。 */
  readonly workspace: WorkspaceReader
  /** F012：项目与代码仓。 */
  readonly projects: ProjectService
  readonly projectFiles: ProjectFiles
  /** F042 IR-003：项目面只读 git 信息。 */
  readonly projectGit: ProjectGitService
  /** F018 FR-008：审批记录的读时派生（Orkest 应答 + CLI 自行处理，读持久会话日志）。 */
  approvalTrace(scope: ApprovalTraceScope): Promise<ApprovalTrace | Rejection>
  /** F016：只对能力开放的读接口（执行调用、evidence 对账与读取；经 orkestCapabilityApi）。 */
  readonly capabilityReads: CapabilityReads
  /** F018：异步——在跑成员进程的启动档要问执行器服务（`sessionLaunchTier`）。 */
  roomView(roomId: string): Promise<RoomView>
  /** F049（design §1 / §5）：移动端投影的统一只读来源，与 `roomView` 共用同一组派生函数。 */
  roomFollowSource(roomId: string): RoomFollowSource
  /** F049（FR-003 / IR-002）：按游标取更早一页移动端投影。 */
  roomPage(input: { roomId: string; before: string }): RoomPage | Rejection
  /** F049（FR-004 / IR-001 / #25）：移动端 Room 推送流（首帧 snapshot + 条目 delta）；取消或关闭即结束。 */
  followRoom(roomId: string, signal?: AbortSignal): AsyncIterable<RoomFollowFrame>
  /** `reuseLast`：直接用最近一次探测结论、不起新探测（探测刚结束后的同步用，BUG-20261121001）；没有结论时照常探测。 */
  executors(options?: ProbeReuse): Promise<readonly ExecutorStatus[]>
  /** 同 {@link executors} 的 `reuseLast`；缺省每次都探测（打开 @ 选择器要看到刚变化的在线状态，BUG-20261115004）。 */
  combos(options?: ProbeReuse): Promise<readonly ComboOption[]>
  /** F014 IR-001：运行时视图（首屏不等探测，后台刷新）。 */
  runtimeView(): Promise<RuntimeView>
  /** F014 FR-017：重新检查（穿透复用时长与额度缓存，进行中合流）。 */
  /** F050 T020：带执行器 id 只重新检查它（其它执行器读数不变）；无参全量。 */
  recheckRuntime(executorId?: string): Promise<RuntimeView>
  codexLogin?(request: CodexLoginRequest, owner: string, signal?: AbortSignal): Promise<CodexLoginReply>
  /** F014 IR-001 / #25：运行时视图推送流；取消或 Core 关闭即结束。 */
  watchRuntime(signal?: AbortSignal): AsyncIterable<RuntimeView>
  /** F044 IR-001：收件箱——强提醒（与 `orkestAttention.current()` 同一派生）+ 按 `dispatchId` 归入的待答审批 / 提问。 */
  actionInbox(): readonly ActionInboxEntry[]
  /** F044 IR-001 / #25：收件箱推送流（存储变化与两本待答账本变化合流）；取消或 Core 关闭即结束。 */
  watchActionInbox(signal?: AbortSignal): AsyncIterable<readonly ActionInboxEntry[]>
  /** F033 FR-006：新建任务弹窗的执行模型列表（三态，有 10 分钟内的已验证结论就不等探测）。 */
  startOptions(): Promise<StartOptions>
  /** F013 IR-002：默认档、编号前缀、全局回退目录、数据位置与构建信息（轻量、不等探测；只供显示）；宿主没装配为 undefined。 */
  coreFacts(): CoreFacts | undefined
  /**
   * F040 IR-001：重新读取某执行器的模型深度（`model` 缺省 = 全部）；读取中再调用等进行中那次的结果。
   * 成功后重探一次组合事实（组合清单与新建弹窗随之刷新）；执行器服务不支持即 `failed`。
   */
  refreshModelEfforts(executorId: string, model?: string): Promise<ModelEffortsRefresh>
  /** F033 FR-016：三态组合事实 + 执行器级事实（校验与新建弹窗用 `allowStale`，拒绝前用 `force` 重探）。 */
  readComboFacts(options?: ComboFactsOptions): Promise<ComboFactsRead>
  /** 先立即产出一次，之后每次（合并后的）存储变更产出一次。 */
  changes(): AsyncIterable<void>
  /** @param signal - 取消（BUG-20261007001）：取消即结束，不再挂在等下一个事件上。 */
  executionEvents(executionId: string, signal?: AbortSignal): AsyncIterable<ExecutionStreamItem>
  /** 关停（F033 FR-010）：拒新、关钩子、停定时器，再有上限地等在途工作结束（缺省 1.5 秒，见 close-budget.ts）。 */
  close(): Promise<void>
  /** F011：生命周期动作（先停再关、关闭 / 归档 / 重新打开 / 恢复、结束会话、转成任务…）。 */
  readonly lifecycle: LifecycleService
  /** F055：CLI 生命周期管理与模型级推荐参与服务。 */
  readonly cliLifecycle: CliLifecycleService
  readonly modelRecommend: ModelRecommendService
  /** F011（design §5「启动续做」）：Core 门开之后由插件入口队列外异步调用；单个操作续做失败只记日志、保持关闸。 */
  resumeLifecycle(): Promise<void>
  /** F038（DR-001 / Q-003）：门开之前逐任务迁移 `starred → pinned`（单任务失败不阻塞）。 */
  migrateStarredToPinned(): Promise<void>
}
