/**
 * T042 — Remote 边界类型（`./types` 子路径）：浏览器经 Typert Remote 看到的全部形状。
 * dsh-typert-generator 要求边界类型从公开的非根类型子路径导出（T041 实测）。
 */
export type { ActivityFact, Dispatch, ExecutionRef, PasteMark, Room, RoomMessage, RoomParticipant, SourceKey, Task, TaskListRow, WorkspaceView } from '@qiaozhi/orkest-core-domain'
export type { AnswerInputInput, InputAnswerResult } from './input-answer.ts'
export type { ActionInboxApproval, ActionInboxEntry, ActionInboxInput } from './action-inbox.ts'
export type { ApprovalAnswer, Mention, ReconcileSummary, Rejection, SendInput, SendResult, StartTaskInput, StartTaskResult, SteerRegistration } from './dispatch-types.ts'
export type { ExecutionAnswer } from './answer.ts'
export type { BuildInfo, CoreFacts } from './core-facts.ts'
export type { ProjectDirEntry, ProjectDirListing, ProjectEntryKind, ProjectFileContent, ProjectFilesInput, ProjectLinkTarget } from './project-files.ts'
export type { InspectProjectDirInput, ProjectDirCheckEntry, ProjectDirInspection, ProjectRepoView, ProjectView } from './project-service.ts'
export type { RuntimeHost, WindowsDrive } from './project-paths.ts'
export type { ProjectFileDiffInput, ProjectFileDiffView, ProjectGitChangeKind, ProjectGitInput, ProjectGitStatus } from './project-git.ts'
export type { Project, RepoRef } from '@qiaozhi/orkest-core-domain'
export type { ContextPreview, PreviewGroup, PreviewInput, PreviewItem } from './preview.ts'
export type { ConfirmModifiedInput } from './coordinator.ts'
export type { AskInput } from './coordinator-ask.ts'
export type { ModelEffortsRefresh, PluginCapabilityAvailability, PluginCapabilityReason, PluginCapabilityState } from '@qiaozhi/orkest-contracts'
export type {
  CliAccountProfileView, CliFamilyManagementView, CliLifecycleState, CredentialCleanupEntryView, CredentialCleanupOutcome,
  DrainingBlockerKind, DrainingBlockerView, ModelRecommendRuleView, PathVerificationInput, PathVerificationResult,
  RuntimeActionMatrix, RuntimeActionName, RuntimeActionPermission, RuntimeManagementView, RuntimePermissionCode,
} from '@qiaozhi/orkest-contracts'
export type { AttachCliRemoteInput, ConfirmRemoveCliRemoteInput } from './remote-runtime.ts'
export type { AttachFlowResult } from './cli-attach-flow.ts'
export type { RemoveActionResult, RemovePreviewResult } from './cli-remove-flow.ts'
export type { RuntimeAccessMode } from './cli-permissions.ts'
export type { SetModelRecommendInput } from './model-recommend-service.ts'
export type { AttentionItem, ComboTier, ComboTierValue, RecommendationFact } from '@qiaozhi/orkest-core-domain'
// F018：审批策略与审批记录（`orkestPolicy`）；单次 / 批量应答（`orkestDispatch`）。
export type {
  AnswerApprovalInput, ApprovalActionInput, ApprovalBatchInput, ApprovalBatchItem, ApprovalBatchItemResult, ApprovalBatchOutcome, ApprovalBatchPreview, ApprovalBatchResult, ApprovalBatchScope,
} from './approval-types.ts'
export type { ApprovalCardAskReason, ApprovalCardInfo, ApprovalCardInfoInput } from './approval-card-info.ts'
export type { ApprovalSettlement, ApprovalSettlementInput } from './approval-settlement.ts'
export type { ApprovalRuleRow, RedLineInput } from './approval-policy.ts'
export type { AnsweredApproval, ApprovalTrace, ApprovalTraceScope, CliHandledCall, ToolCallResult } from './approval-trace.ts'
export type {
  ApprovalAction, ApprovalBasis, ApprovalBasisKind, ApprovalCwdSource, ApprovalRule, ApprovalRuleLifetime, ApprovalSubject, ApprovalTier, RedLine,
} from '@qiaozhi/orkest-core-domain'

// F011：会话面与任务生命周期（watchRoomList / roomView 扩展 / 先停再关预览 / 新会话）。
export type { LifecycleEvent, LifecycleEventDetail, LifecycleEventKind, RoomEndReason } from '@qiaozhi/orkest-core-domain'
export type { RoomLifecycleView, RoomListRow, TaskLifecycleSummary, TaskRoomRow } from './room-list.ts'
export type {
  MemberLine, MobileComboSnapshot, MobileDispatch, MobileExecution, MobileMessage,
  RoomFollowFrame, RoomFollowSource, RoomHeader, RoomItem, RoomItems, RoomPage,
} from './room-follow-types.ts'
export type { InFlightItem, WindDownPreview } from './wind-down.ts'
export type { StartRoomInput } from './room-lifecycle.ts'
export type { LifecycleScope } from './scope-gate.ts'
export type { WindDownAction } from './lifecycle-service.ts'

import type { AcceptanceReport, ActivityFact, ApprovalTier, AttentionItem, CoordinatorCall, Dispatch, ExecutionRef, Room, RoomMessage, RoomParticipant, WorkspaceView } from '@qiaozhi/orkest-core-domain'
import type { RoomLifecycleView } from './room-list.ts'
import type { OutputDiffStat } from './room-outputs.ts'
import type { AuthState, FacetEnvelope, OutputRef } from '@qiaozhi/orkest-contracts'
export type { OutputDiffStat } from './room-outputs.ts'

/** 协调调用的边界形状：`recommend_args`（模型给的原始入参）转成 JSON 串，Typert 边界不收无约束的 unknown。 */
export type CoordinatorCallView = Omit<CoordinatorCall, 'recommend_args'> & { readonly recommendArgsJson?: string }

/** Room 视图：一次取齐 Room 工作面需要的 canonical 记录与时间线（只读投影）。 */
export interface ReferenceRepoView {
  readonly repo_id: string
  readonly display_name: string
  readonly removed: boolean
}

/** F056 T025：归属到某次派工/执行的已落盘追加指令（只投影定位与状态，不下发原始操作日志）。 */
export interface SteerFollowupView {
  readonly operationId: string
  readonly dispatchId: string
  readonly executionId: string
  readonly participantId: string
  readonly messageId: string
  readonly body: string
  readonly createdAt: string
  readonly status: 'delivered' | 'pending' | 'failed'
}

export interface RoomView {
  readonly room: Room | null
  /** F052 FR-011：本 Room 作用域当前审批档（任务档或独立会话档，`tierOfScope`）；输入框的组合选择据此置灰不支持该档的执行器。旧版本没有。 */
  readonly approvalTier?: ApprovalTier
  /** F043 IR-001：独立会话的工作目录视图（任务里的会话缺省，取任务行）。 */
  readonly workspace?: WorkspaceView
  /** F016：本 Room 所属任务的验收结论上报（按上报时刻；时间线据此出验收结论事件行）。旧版本没有。 */
  readonly acceptanceReports?: readonly AcceptanceReport[]
  readonly participants: readonly RoomParticipant[]
  readonly messages: readonly RoomMessage[]
  readonly dispatches: readonly Dispatch[]
  readonly executions: readonly ExecutionRef[]
  readonly timeline: readonly ActivityFact[]
  /** F005：本 Room 的派生提醒（固定顺序）。 */
  readonly attention: readonly AttentionItem[]
  /** F009 IR-006：本 Room 的协调调用（协调形态卡头的载体、「再请一次」沿用的 trigger）。 */
  readonly coordinatorCalls: readonly CoordinatorCallView[]
  /** F033：行为档案（标签、原语、能否新派）——UI 不 value-import core-domain（静默失效清单 #5），经投影取。 */
  readonly behaviors?: readonly BehaviorView[]
  /** F033：默认行为（与 send 同一个判定）。 */
  readonly defaultBehavior?: NonNullable<Dispatch['mode']>
  /** F033：本 Room 所属范围的行为组合实例（由派工派生，最近活动在前）。 */
  readonly comboInstances?: readonly ComboInstanceView[]
  /**
   * F018 design §5.5 / UX-003：本 Room 里成员进程「仍按旧策略」的在跑执行——进程启动时的审批档与任务当前档在执行器的
   * `process_bound_tiers` 上不一致（Claude 严格档注入随进程启动、下次拉起才生效）。只列过时的；成员卡据此提示。
   */
  readonly staleApprovalProcesses?: readonly StaleApprovalProcess[]
  /**
   * F036 FR-002：本 Room 里启动接管最终失败的成员会话（每位成员只看最近的那次执行，挂在这一行上）；成员卡据此写明
   * 「会话未接管：<原因>；续派时会再尝试接管，取不到会换新会话」。之后取到写句柄即消失。
   */
  readonly claimFailures?: readonly StartupClaimFailureHint[]
  /** F012 `AC-008`：本 Room 派工记过的参考仓（含后来移除的，历史派工要能写出名字）。 */
  readonly referenceRepos?: readonly ReferenceRepoView[]
  /** F015：本 Room 派工的产出引用（Room 产出行，FR-008）。 */
  readonly outputs?: readonly OutputRef[]
  /** BUG-20261215007：本 Room 产出文件对应执行的工作区变更统计（key = OutputRef.id；无快照差异时缺省）。 */
  readonly outputStats?: Readonly<Record<string, OutputDiffStat>>
  /** F015：本 Room 所属任务的插件 facet（概览简况，FR-009）。 */
  readonly facets?: readonly FacetEnvelope[]
  /** F011（TR-002）：与本 Room 相关的生命周期事件（本 Room 的 + 现属任务的任务级事件，按时间）——时间线系统行。 */
  readonly lifecycleEvents?: RoomLifecycleView['lifecycleEvents']
  /** F011：现属任务的生命周期摘要（独立会话缺省）。 */
  readonly taskLifecycle?: RoomLifecycleView['taskLifecycle']
  /** F011（UX-003）：同任务的全部会话，按创建时间（独立会话为空）——会话切换条。 */
  readonly taskRooms?: RoomLifecycleView['taskRooms']
  /** F011：作用域有进行中的生命周期动作（输入框只读「正在关闭…」）。 */
  readonly closing?: RoomLifecycleView['closing']
  /** F056 T025：本 Room 的追加指令归属投影（复用 `steer` operation 事实）。 */
  readonly steerFollowups?: readonly SteerFollowupView[]
}

/** F036：一条「会话未接管」提示（成员卡用）。 */
export interface StartupClaimFailureHint {
  readonly executionId: string
  readonly reason: string
}

/** F018：一个「仍按旧策略」的成员进程（成员卡提示用）。 */
export interface StaleApprovalProcess {
  readonly executionId: string
  readonly launchTier: ApprovalTier
  readonly currentTier: ApprovalTier
}

/** F033：一条行为档案的只读视图。 */
export interface BehaviorView {
  readonly mode: NonNullable<Dispatch['mode']>
  readonly label: string
  /** v0.1 新派工可选（讨论 / 实现 / 检视）；旧值只用于显示历史。 */
  readonly selectable: boolean
  readonly session: 'continue' | 'fresh' | 'reviewer'
  readonly requiredRoles: readonly NonNullable<Dispatch['context_refs']>[number]['role'][]
  readonly adoption: boolean
  readonly promptNote: string
  /** F016：行为当前不可用（「执行」需要 Evidence 插件）时为 false；可用时缺省。 */
  readonly available?: false
}

/** F033：一个行为组合实例的只读视图（派生值，不落盘）。 */
export interface ComboInstanceView {
  readonly id: string
  readonly comboId: string
  readonly comboLabel: string
  readonly defVersion: string
  readonly dispatchIds: readonly string[]
  readonly currentNode?: string
  readonly nextNodeId?: string
  /** F016 T042：下一节点名（「归入」选择显示用）。 */
  readonly nextNodeLabel?: string
  readonly nextBehavior?: NonNullable<Dispatch['mode']>
  /** F016 T042：下一节点回到原作者时，原作者的执行组合。 */
  readonly nextAuthorComboRef?: string
  /** F016-CODE-047：下一节点回到原作者时原作者的参与者 id（输入框按 @ 的成员判断能否归入，与 Core 同口径）。 */
  readonly nextAuthorParticipantId?: string
  /** F016-CODE-047：原作者是其组合在该 Room 的默认成员（按组合 @ 时 Core 映射到的就是他）。 */
  readonly nextAuthorDefault?: true
  readonly ended: boolean
  readonly lastActivityAt: string
  readonly lastVerdict?: 'pass' | 'fail' | 'undetermined' | 'no_result'
}

/** 执行器状态：置灰（能力位）、只读原因（离线 / 未加载）与额度三态（FR-012）的数据源。 */
/** 派工弹窗与 Room 用的执行器事实：定义与派生在 core-domain（F014 T018，运行时视图的唯一汇总点）。 */
export type { ExecutorStatus, RuntimeView, RuntimeExecutorView, RuntimeCapability, RuntimeCombo, RuntimeInflight, RuntimeMemberProcess, RuntimeNativeView, RuntimeTab, InventoryRow } from '@qiaozhi/orkest-core-domain'

/** 可被 @ 的执行组合（输入框的成员选择）。 */
export interface ComboOption {
  /** F014（VS-59）：该组合正生效的观测窗口的恢复时刻；缺省 = 没有。 */
  readonly observedResetsAt?: number
  readonly comboRef: string
  readonly comboLabel: string
  readonly executorId: string
  readonly model: string
  readonly effort?: string
  /** 仅「默认深度」变体（无 `effort`）：CLI 报告的默认深度，只作界面提示，不进 `comboRef`（BUG-20260929003）。 */
  readonly defaultEffort?: string
  /** F040 UX-001：该执行器的深度目录可按需重新读取——深度子菜单末尾给「不准？」。 */
  readonly effortsRefreshable?: true
  readonly configId?: string
  /** 来自该执行器上次已验证的目录（本次目录未知，F033 FR-016）：@ 清单标注「目录未刷新」。 */
  readonly catalogStale?: boolean
  /** 该组合的模型是 CLI 报告的当前默认模型（BUG-20261004007）；CLI 不报告时缺省。dsh 成员 = 所属 profile 的默认模型（`agent-default-model`）。 */
  readonly cliDefault?: boolean
  /**
   * BUG-20261206003：模型给人看的名字（执行器运行时信息 `modelLabels`），如 `Opus 5.5`、`DeepSeek V4.1 Flash`；上下文是 1M 的不写，
   * 不是 1M 且读得到时写在后面（`· 256K`）。只作展示，不进 `comboRef`、不落盘；读不到缺省，界面退回 `model`。
   */
  readonly modelLabel?: string
  /** BUG-20261206003：模型所属 provider 的显示名（dsh 成员按 provider 分组，如 `OpenCode Go`）；其它执行器缺省。 */
  readonly providerLabel?: string
  /** F033 FR-016 三态（`startOptions` 给出；@ 清单只含非不可用的，缺省按可用读）。 */
  readonly availability?: 'available' | 'unknown' | 'unavailable'
  /** 未知 / 不可用的原因。 */
  readonly reason?: string
  /**
   * F052 FR-011：执行器不支持的审批档与原因（执行器描述 `unsupported_tiers` / `unsupported_tier_reasons`）。组合照列，界面按作用域档位
   * 置灰并写原因；缺省 = 三档都支持。
   */
  readonly unsupportedTiers?: readonly ApprovalTier[]
  readonly unsupportedTierReasons?: Readonly<Partial<Record<ApprovalTier, string>>>
}

/** F033 FR-006：新建任务弹窗的执行模型列表——组合三态 + 执行器级事实（从未验证过的离线执行器没有组合，靠它说明原因）。 */
export interface StartOptions {
  readonly options: readonly ComboOption[]
  readonly executors: readonly { readonly executorId: string; readonly displayName: string; readonly state: 'online' | 'offline' | 'unknown'; readonly reason?: string; readonly auth?: AuthState }[]
}

/** Room 执行事件：在飞时含实时交互，历史回放只含工具过程。 */
export interface ExecutionStreamItem {
  readonly kind: string
  readonly seq?: number
  readonly delta?: string
  readonly callId?: string
  readonly name?: string
  readonly requestId?: string
  readonly approvalKind?: string
  readonly detailJson?: string
  /** 审批请求里执行器给出的选项（`ApprovalOption[]` 的 JSON，F007 IR-004）；缺省 = 按「允许 / 拒绝」二选渲染。 */
  readonly optionsJson?: string
  /** 工具结果的终态（`completed` / `failed` / `cancelled`，F007 IR-003）；缺省 = 执行器没给。 */
  readonly status?: string
  readonly state?: string
  readonly code?: string
  readonly message?: string
  /** F008 IR-003：`input_request` 的全部题目（`InputQuestion[]` 的 JSON）；缺省 = 单题旧形状，只读呈现 `message`。 */
  readonly questionsJson?: string
  /** `input_request` 已被适配器结算、不可应答时为 false（只读卡）；缺省可应答。 */
  readonly answerable?: boolean
  /** `input_request` 的发起方说明（子 agent 提问时「子 agent：<description>」）。 */
  readonly origin?: string
}
