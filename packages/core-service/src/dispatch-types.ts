/**
 * orkestDispatch 的对外类型（design §4）。
 */
import type { ComboSnapshot, ExecutorDescriptor, ExecutorService, OrkestAdmissionService, RateLimitWindow, RuntimeService } from '@qiaozhi/orkest-contracts'
import type { ApprovalTier, ComboLimit, Dispatch, ModeSource, PasteMark, Room, RoomMessage, SourceKey, Task, WorkMode } from '@qiaozhi/orkest-core-domain'

import type { CoreDeps } from './deps.ts'
import type { ScratchPort } from './scratch-port.ts'

/** @ 的目标：已存在的成员，或执行组合（该组合的默认成员）。 */
export type Mention = { readonly participantId: string } | { readonly comboRef: string }

export interface SendInput {
  /** 显式回复的同会话来源。只用于消息定位，不改变收件人或上下文范围。 */
  readonly replyTo?: RoomMessage['reply_to']
  readonly roomId: string
  readonly clientMessageId: string
  readonly body: string
  readonly mentions: readonly Mention[]
  /** F004 工作模式；缺省按 Q-004 推导并记 mode_source = default。 */
  readonly mode?: WorkMode
  /** 给了 mode 时的来源（缺省 user）。 */
  readonly modeSource?: ModeSource
  /** 范围覆盖：收窄（去掉某几项）/ 扩大（改为讨论模式的范围）。 */
  readonly override?: { readonly removed?: readonly SourceKey[]; readonly expanded?: boolean }
  /** 验证模式的被验证派工；派工弹窗总是传入预览里显示的那一条（DOC-023）。 */
  readonly subjectDispatchId?: string
  /** 正文里经粘贴进入的区间（UTF-16 偏移），供 context_manual 判定。 */
  readonly pasteMarks?: readonly PasteMark[]
  /** F033：检视对象为文件路径（相对工作区；只对检视有效）。 */
  readonly subjectPaths?: readonly string[]
  /**
   * F033 T042：带推荐关联发送 = 确认这条推荐（草稿即确认）。一律走修改后确认，指令以正文为准；须恰好 @ 一位成员。
   */
  readonly recommendationId?: string
  readonly findingVersions?: Readonly<Record<string, number>>
  /**
   * F016 T042：归入哪个进行中的行为组合实例（`'new'` = 新开）。候选里有「验证」实例、或非验证候选多于一个时必填，
   * 否则以 `combo_instance_mismatch` 拒绝；选了非候选同样拒绝。
   */
  readonly comboInstanceId?: string
  /** F016 T044：带推荐关联发送时整条移除推荐上的 `finding_brief`（草稿「附 N 条 Finding」条上的移除）。 */
  readonly dropFindingBrief?: boolean
}

/** 结构化拒绝：UI 原样呈现 message；code 供程序分派。 */
export interface Rejection {
  readonly ok: false
  readonly code:
    | 'not_ready' | 'no_mention' | 'unknown_target' | 'room_not_found' | 'member_in_flight' | 'idempotency_conflict' | 'dispatch_not_found'
    | 'capability_unsupported' | 'stop_rejected' | 'execution_unknown' | 'approval_not_pending' | 'approval_settled' | 'approval_not_settled' | 'approval_rejected' | 'executor_unavailable'
    // F008 IR-004：提问不在待作答（已答 / 已过期 / 执行不在等作答）/ 执行器未接受这次作答
    | 'input_not_pending' | 'input_rejected'
    // F014：换会话（成员不在 / 在飞 / 没有会话 / 不能续接）
    | 'participant_not_found' | 'participant_busy' | 'no_session' | 'resume_unsupported'
    // F005（design §4，DOC-074）：推荐已被处理 / 前提已变（规则码见 rule）/ 协调载体不在清单
    | 'not_proposed' | 'precondition_changed' | 'unknown_carrier'
    /** F004：send 的模式 / 覆盖 / 被验证对象 / 粘贴标记不合法（S0 校验，写 intent 之前，F004-CODE-003）。 */
    | 'invalid_input'
    /** F009：setFlags 的目标任务不存在。 */
    | 'task_not_found'
    /** F033 FR-010 / FR-011：Core 启动失败（message 带原因）/ 另一个 Orkest 实例持有实例锁（message 带 pid 与锁文件路径）。 */
    | 'start_failed' | 'instance_locked'
    /** F033 FR-018：只有 failed 的派工能确认已知悉。 */
    | 'not_failed'
    /** F018 FR-006：批量应答的 token 不认识（快照已失效 / 宿主重启过）。 */
    | 'approval_batch_expired'
    /** F018 FR-003：撤销的规则不存在。 */
    | 'rule_not_found'
    /** F016 IR-008：直接派工的「归入实例」已不在进行中，或下一节点行为与本次不符（只在 send 路径校验）。 */
    | 'combo_instance_mismatch'
    /** F016：`dispatch.policy` 拒绝 / 行为当前不可用（「执行」需要 Evidence），send 路径任何写入之前。 */
    | 'policy_denied' | 'behavior_unavailable'
    /** F016：能力推荐没给目标、Core 也取不到缺省目标（DOC-026）。 */
    | 'no_available_target'
    /** F011（IR-004）：作用域正在关闭 / 任务已关闭或已归档 / 会话已结束；转成任务与改目标；先停再关。 */
    | 'scope_closing' | 'task_closed' | 'task_archived' | 'room_ended' | 'room_not_independent' | 'in_flight' | 'goal_conflict'
    | 'scope_changed' | 'stop_failed' | 'invalid_transition'
    /** F052 FR-011：目标执行器不支持作用域当前审批档（执行器描述 `unsupported_tiers`；message 带执行器给的原因）。 */
    | 'tier_unsupported'
    /** F012：项目与代码仓（FR-001 / FR-002 / FR-003）。 */
    | 'project_not_found' | 'path_not_found' | 'path_not_directory' | 'primary_in_use' | 'repo_not_found' | 'repo_duplicate' | 'repo_is_primary' | 'repo_is_reference' | 'project_workspace_locked' | 'project_archived' | 'task_project_locked'
    /** F042 FR-002：路径规整与校验的新分支（`path_not_readable` 从 `path_not_found` 拆出）。 */
    | 'path_not_readable' | 'dangerous_root' | 'unc_unsupported' | 'wsl_other_distro' | 'wsl_distro_unknown' | 'windows_drive_path'
    /** F042 IR-003：项目面只读 git 信息（不是仓库 / 本机没有 git / 一次读取超过总时长上限）。 */
    | 'not_a_repo' | 'git_unavailable' | 'timeout'
    /** F012：项目文件（IR-003）。 */
    | 'path_outside_root' | 'too_large' | 'binary' | 'root_unavailable'
    /** F049（IR-002）：移动端 Room 分页游标非法或不属于目标 Room。 */
    | 'invalid_cursor'
  readonly message: string
  /** 只在 precondition_changed 时填：哪条前提变了（validateConfirm 的规则码，或 confirm_in_progress）。 */
  readonly rule?: string
  /** F033 FR-006：startTask 已建好任务、首派被拒时带上任务 id（弹窗可原样重试补齐，或关窗后在会话 tab 补派）。 */
  readonly taskId?: string
  /** F011：`stop_failed` 时停不下来的派工与原因。 */
  readonly dispatchId?: string
  readonly reason?: string
}

/** F033 FR-006：新建任务两步弹窗的「确认并开始」。 */
export interface StartTaskInput {
  /** F012：任务所属项目；缺省 = 无项目。 */
  readonly projectId?: string
  readonly goal: string
  /** F038-CODE-039：首派指令正文（缺省 = 目标）。新建页的附件只进这里，不进任务目标（目标进每次派工的装配、列表投影与搜索）。 */
  readonly instruction?: string
  readonly comboRef: string
  /** 首派行为：实现（缺省，开发组合的起点）或讨论。 */
  readonly behavior?: 'implement' | 'discuss'
  readonly idempotencyKey: string
  /** F018 FR-001：新建任务所选审批档（缺省 `standard`）。 */
  readonly approvalTier?: ApprovalTier
}

export type StartTaskResult =
  | { readonly ok: true; readonly task: Task; readonly room: Room; readonly message: RoomMessage; readonly dispatches: readonly Dispatch[] }
  | Rejection

/**
 * 审批应答的结果：repeated = 这是一次重复应答，返回的是第一次的决定，本次的动作（记住 / 授权 / 升档）**未执行**
 * ——界面提示「该请求已被应答，本次选择未生效」（F018 design §5.6）。`ruleIds` = 本次写入（或已存在）的规则 id。
 */
export interface ApprovalAnswer {
  readonly ok: true
  readonly operationId: string
  readonly decision: 'allow' | 'deny'
  readonly repeated: boolean
  readonly ruleIds?: readonly string[]
}

export interface SteerRegistration {
  readonly operationId: string
  readonly participantId: string
}

export type SendResult =
  | { readonly ok: true; readonly message: RoomMessage; readonly dispatches: readonly Dispatch[]; readonly steers: readonly SteerRegistration[] }
  | Rejection

export interface Timers {
  setTimeout(fn: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
}

/**
 * F005：派工目标清单上的一个执行组合与它此刻的事实（F002 探测）。v0.1 额度按执行器读，同一执行器的组合共用窗口。
 * dsh 原生成员执行器与其它执行器同一条路径进这份清单（F041 T009：在线且目录已验证即出组合，不可用即不出）。
 */
export interface ComboFact {
  readonly comboRef: string
  readonly label: string
  /** 登录有效且执行器可用（派生值：`availability === 'available'`，现有读取方语义不变）。 */
  readonly available: boolean
  /**
   * 组合可用性三态（F033 FR-016）：`unknown` = 没拿到确定性结论（目录未知 / 状态未知，沿用上次已验证目录出的组合），
   * **不得**据以拒绝；`unavailable` = 执行器确定性离线。缺省按 `available` 推断（旧装配 / 测试替身）。
   */
  readonly availability?: ComboAvailability
  /** `unknown` / `unavailable` 的原因（类别 + 原文，供拒绝文案与「目录未刷新」标注）。 */
  readonly reason?: string
  /** 本组合来自该执行器上次已验证的目录（本次目录未知 / 状态未知）。 */
  readonly catalogStale?: boolean
  /** 执行器 id 与模型 / 深度（与 comboRef 同源，免得读取方再解析 ref）。 */
  readonly executorId?: string
  readonly model?: string
  readonly effort?: string
  /** 仅「默认深度」变体：CLI 报告的默认深度提示（不进 comboRef，BUG-20260929003）。 */
  readonly defaultEffort?: string
  /** 该执行器的深度目录可按需重新读取（F040 FR-006）。 */
  readonly effortsRefreshable?: boolean
  /** F040 FR-011：该执行器新拉起的会话经文本交接块提交宿主工具（运行时信息 `hostToolChannel`）。 */
  readonly hostToolChannel?: 'text_block'
  /** BUG-20261023001：已知能力限制（用户 MCP 不可用 / 运行中不能追加）；没有限制时缺省。 */
  readonly limits?: readonly ComboLimit[]
  /** `rate_limits` 能力位。 */
  readonly rateLimits: boolean
  readonly windows?: readonly RateLimitWindow[]
  /**
   * 执行器实现了封闭执行入口（F007 FR-011，`ExecutorListing.sealed`）：只有 true 的组合能当协调载体；
   * 缺省按「没有」处理。派工目标不看它。
   */
  readonly sealed?: boolean
  /** 模型是 CLI 报告的当前默认模型（BUG-20261004007）。 */
  readonly cliDefault?: boolean
  /** BUG-20261206003：模型显示名 / 所属 provider 显示名（运行时信息 `modelLabels` / `modelProviders`；只作展示）。 */
  readonly modelLabel?: string
  readonly providerLabel?: string
  /** F052 FR-011：执行器不支持的审批档与原因（取自执行器描述；组合本身照列，按作用域档位置灰 / 拒绝）。缺省 = 三档都支持。 */
  readonly unsupportedTiers?: readonly ApprovalTier[]
  readonly unsupportedTierReasons?: Readonly<Partial<Record<ApprovalTier, string>>>
}

/** 组合可用性三态（F033 FR-016）。 */
export type ComboAvailability = 'available' | 'unknown' | 'unavailable'

/**
 * 执行器级的探测事实（F033 FR-016）：校验据此区分「没见过（目录未知）」与「确实没有（目录已验证）」以及「执行器离线」。
 * 不落盘、不进协作元信息快照。
 */
export interface ExecutorFact {
  readonly executorId: string
  /** `online` = 本次在线；`offline` = 确定性离线（缺二进制 / 未登录等）；`unknown` = 状态未知（探测超时 / 非确定性异常）。 */
  readonly state: 'online' | 'offline' | 'unknown'
  /** 本次目录：`verified` 已读到；`unknown` 读取失败 / 超时；`unreported` 不报目录（不产生组合、不参与新鲜度）。离线时为 `unreported`。 */
  readonly catalog: 'verified' | 'unknown' | 'unreported'
  /** 本次没拿到目录、改用该执行器上次已验证的目录出组合。 */
  readonly catalogStale?: boolean
  /** 目录（当前或沿用的）里深度表已读到的模型；不在其中的模型深度按未知。 */
  readonly effortsKnown?: readonly string[]
  /** 离线 / 未知的原因。 */
  readonly reason?: string
}

/** `comboFacts` 的读法（F033 FR-016）。 */
export interface ComboFactsOptions {
  /** 跳过复用时长，强制探测一次（仍经注册表的在途合并）。 */
  readonly force?: boolean
  /** 有不超过该时长（毫秒）的**已验证**结论就立即返回它并后台刷新；没有才等一次探测（校验与新建弹窗用 600_000）。 */
  readonly allowStale?: number
  /**
   * F033-CODE-009：本次判定所涉的执行器。给了就只看它们各自最近一次已验证的时间（别的执行器持续未知不拖住这次判定）；
   * 不给按整轮口径（本次探测里报告了目录状态的执行器都已验证）。
   */
  readonly executors?: readonly string[]
}

/** 一次读取的结论：三态组合事实 + 执行器级事实 + 本次是否等过一次新探测（「一次请求最多等一次探测」据此判断）。 */
export interface ComboFactsRead {
  readonly combos: readonly ComboFact[]
  readonly executors: readonly ExecutorFact[]
  readonly waited: boolean
}

export interface DispatchDeps extends CoreDeps {
  readonly verifyFindingBrief?: (taskId: string, brief: NonNullable<Dispatch['finding_brief']>, versions: SendInput['findingVersions']) => boolean
  readonly executors: ExecutorService
  /** 执行组合 ref → 组合快照；不可解析返回 undefined（S0 拒绝）。 */
  readonly resolveCombo: (comboRef: string) => ComboSnapshot | undefined
  /** 启动时的全局工作目录：只作没有 `workspace_path` 的派工的回退，按派工取目录经 `workspaceOfDispatch`（#48）。 */
  readonly fallbackWorkspace: string
  /** F043：草稿目录端口。**必填**：漏接线即编译失败，缺端口绝不退回全局目录、也不当作旧工作（F043-DOC-006）。 */
  readonly scratch: ScratchPort
  readonly timers?: Timers
  /** 启动窗口（DQ-003：3 秒）。 */
  readonly startWindowMs?: number
  /** 运行时 id（v0.1 恒为本机 `local`）。 */
  readonly runtimeId?: string
  /**
   * 事件流出现 `orkest/replay-gap` 时从 dsh session 日志重建该执行（与重启路径同一个函数，T019 / T022）。
   * 缺省（生产装配）由 DispatchService 按锚点读日志重建（recovery.rebuildFromLog，CODE-012）；测试可注入替身。
   */
  readonly rebuild?: (executionId: string) => Promise<void>
  /** 事件流断开后重订阅前的等待（毫秒；测试用小值）。 */
  readonly resubscribeDelayMs?: number
  /**
   * F033：读工作区里的文件（检视对象为文件路径时，交付读取它算摘要；读不出返回 undefined → unreadable_source）。
   * 缺省按 `workspace` 解析相对路径、经 node:fs 读（v0.1 只有本机 runner；远程 runner 接入时改由 runtime 提供）。
   */
  readonly readWorkspaceFile?: (path: string, workspace: string) => Promise<string | Uint8Array | undefined>
  /** 只读读取会话日志（启动对账与重新探测凭锚点判定用；生产：`sessionPersistence.open(id, 'read')`）。 */
  readonly readSessionEvents?: (sessionId: string) => Promise<readonly unknown[]>
  /** 本机运行时信息（`ctx.orkestRuntimes`）：执行器离线时取可读原因；缺省时只说「离线」。 */
  readonly runtimes?: Pick<RuntimeService, 'local'>
  /** 执行器可用性判定（CODE-005）：缺省由 DispatchService 按 executors / runtimes 建一个。 */
  readonly availability?: { reasonFor(executorId: string): Promise<string | undefined>; controlReasonFor?(executorId: string): Promise<string | undefined>; descriptors?(): readonly Pick<ExecutorDescriptor, 'id' | 'displayName' | 'unsupported_tiers' | 'unsupported_tier_reasons'>[] | undefined }
  /** 可用性结论的有效期（毫秒，缺省 30 秒）。 */
  readonly availabilityTtlMs?: number
  /** staleness 扫描间隔（毫秒，缺省 15 秒）。 */
  readonly stalenessScanMs?: number
  /** 启动对账前等待引用到的执行器适配器注册的上限（毫秒，缺省 10 秒）。 */
  readonly adapterWaitMs?: number
  /** F005：派工目标清单与额度（生产由装配层按 F002 探测提供）。缺省 = 不挂协作元信息（F003 / F004 的装配不变）。 */
  readonly comboFacts?: () => Promise<readonly ComboFact[]>
  /** F005：服务级登记的宿主工具名（`DispatchService.registerHostTools` 之后有值）。缺省 / undefined = 未登记，不写 host_tools_*。 */
  readonly hostToolNames?: () => readonly string[] | undefined
  /** F040 T031：启动被拒 `incompatible_version`（版本 / 宿主工具通道已变）时重探组合事实，下一次 start 拿到新通道。 */
  readonly reprobeComboFacts?: () => Promise<void>
  /**
   * F018：项目规则的作用域（工作区所在 git 仓库根，worktree 解析到主 checkout；不在仓库内时为工作区目录）。
   * 生产装配传 `scopeRootResolver(workspace)`（`scope-root.ts`，解析一次并缓存，与策略服务共用同一个）；缺省按 `workspace`。
   */
  readonly scopeRootFor?: (workspace: string) => Promise<string>
  /** F055：统一派工准入服务（按家族/账号状态拦截新交付并管理在途占位）。 */
  readonly admission?: OrkestAdmissionService
}

/** 启动对账的汇总（同时写进一条 kind = reconcile 的 operation）。 */
export interface ReconcileSummary {
  readonly conclusions: readonly { readonly subject: string; readonly conclusion: string }[]
}
