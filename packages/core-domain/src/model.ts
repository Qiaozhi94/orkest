/**
 * T005 / DR-001 / DR-002 / DR-004 / DR-006 / DR-011 — Core 记录的类型（F003 使用的子集）。
 *
 * 字段以 `docs/orkest-system-design.md` §3 为准；与系统设计的有意差异（ExecutionRef 不用
 * `idle` / `turn_ref`、新增 `interrupted`）见 F003 design §3。F004 起新增的字段（`mode?`、`context_policy?`、`context_manual?`）一律 optional——storage domain 新增字段
 * 必须 optional，否则旧记录会被 `backup-and-skip` 静默挪走（CLAUDE.md 静默失效清单第 2 条）。
 */
import type { ApprovalTier, RedLine } from './approval-tier.ts'
import type { CommandOutcomeDetail, EdgeOutcome } from './behavior-combo.ts'
import type { PrimitivesSnapshot } from './behavior-profile.ts'
import type { DispatchOrigin, DispatchRecommendation, RecommendationOutcome, ScheduleCheck } from './f005-records.ts'
import type { DispatchF012Fields } from './f012-records.ts'
import type { DispatchF014Fields, ExecutionF014Fields, ParticipantF014Fields } from './f014-records.ts'
import type { ExecutionF043Fields, ScratchPathField } from './f043-records.ts'
import { FAILURE_CLASSES } from '@qiaozhi/orkest-contracts'
import type { ContextRefKind, ContextRefView, IndependenceView, ServiceRejection, WorkMode } from '@qiaozhi/orkest-contracts'

/** Task 生命周期（与 `work_state` 正交）。 */
export type TaskLifecycle = 'open' | 'closed' | 'archived'

/** Task 工作状态。F003 只在创建时写 `idle`，之后不更新，任何消费方不得把它读作任务状态（spec §5）。 */
export type TaskWorkState = 'idle' | 'queued' | 'active' | 'waiting' | 'blocked' | 'failed'

export interface Task extends ScratchPathField {
  readonly task_id: string
  readonly key?: string
  readonly project_id?: string
  readonly title?: string
  readonly title_source?: 'manual' | 'automatic' | 'fallback'
  readonly goal: string
  readonly lifecycle: TaskLifecycle
  readonly work_state: TaskWorkState
  readonly pinned: boolean
  readonly starred: boolean
  readonly created_at: string
  readonly updated_at: string
  readonly closed_at?: string
  // ---- F018（DR-001；optional、不回填）：读取一律经 `taskApprovalTier` / `taskRedLines`——缺省读作 standard 与默认两条红线。
  readonly approval_tier?: ApprovalTier
  /** 空数组 = 用户删光了红线，不补默认。 */
  readonly red_lines?: readonly RedLine[]
  // ---- F011（DR-003 / DR-004；optional、不回填）：缺省 `goal_revision` 读作 1、`archived_from` 读作 open。
  readonly goal_revision?: number
  readonly archived_from?: 'open' | 'closed'
  readonly archived_at?: string
}
export interface Room extends ScratchPathField {
  readonly room_id: string
  readonly task_id?: string
  readonly project_id?: string
  readonly title: string
  readonly title_source?: 'manual' | 'automatic' | 'fallback'
  readonly state: 'active' | 'ended'
  readonly coordinator_combo_ref?: string
  readonly lead_participant_id?: string // 用户指定的默认接话成员
  readonly created_at: string
  readonly ended_at?: string
  // ---- F011（DR-002；optional、不回填）：转成任务时写 `linked_at`；`end_reason` 缺省读作 user（不可恢复）。
  readonly linked_at?: string
  readonly end_reason?: RoomEndReason
  /** BUG-20261012008（optional、不回填）：归档时刻；只有用户结束的会话能归档，恢复即去掉。归档不删除任何记录。 */
  readonly archived_at?: string
  readonly pinned?: boolean // F038 DR-002：会话置顶，旧记录无需回填
  readonly approval_tier?: ApprovalTier // F038 DR-004：独立会话的档位，任务内取任务档
}

/** F011（DR-002）：`user` = 用户结束（永不恢复）；`task_lifecycle` = 随任务关闭 / 归档结束，任务回到 open 时恢复。 */
export type RoomEndReason = 'user' | 'task_lifecycle'
/** F062：参与者角色（只对 agent 写入；历史记录无此字段，投影层按确定性 ID 反推，不回填）。 */
export const PARTICIPANT_ROLES = ['default', 'reviewer', 'numbered'] as const
export type ParticipantRole = (typeof PARTICIPANT_ROLES)[number]
export interface RoomParticipant extends ParticipantF014Fields {
  readonly participant_id: string
  readonly room_id: string
  readonly kind: 'user' | 'agent' // Coordinator 不是参与者（ADR-0011）
  readonly combo_ref?: string
  readonly role?: ParticipantRole
  readonly state: 'active' | 'left'
  readonly joined_at: string
  readonly left_at?: string
}
export interface RoomMessage {
  readonly message_id: string
  readonly room_id: string
  readonly seq: number
  readonly author_participant_id: string
  /** 用户消息正本。引导关系不在消息上，只由 `operations(kind = steer)` 承载（DR-011）。 */
  readonly body: string
  readonly mentions: readonly string[]
  readonly body_digest: string
  readonly reply_to?: { readonly kind: 'message' | 'execution'; readonly id: string }
  readonly created_at: string
}

/** Dispatch 状态（F003 子集；`proposed` 由 F005 引入）。 */
export type DispatchState = 'proposed' | 'pending_start' | 'submitted' | 'settled' | 'failed' | 'cancelled'

/**
 * Core 自有的失败码：与执行器失败分类是不同的码，不互相冒充（spec §5）。
 * - `start_interrupted`：未交给执行器——启动窗口内进程重启、对账判定未交付，或交付前段（W1a / W1b）的非执行器错误
 * - `interrupted`：重启后接管，锚点轮次被补闭合或没有 `turn/end`
 * - `unreachable`：用户放弃 `unknown` 的执行
 * - `delivery_unknown`：交付窗口内崩溃、重启时读不出会话日志——可能已交给执行器，也可能没有（F037）；
 *   按「可能已执行」对待，不得被称为「未交付」
 * - `missing_source` / `unreadable_source` / `verify_session_reuse`：F004 交付前的装配失败（必需来源没有候选 / 不可读 /
 *   验证派工选出的会话等于被验证派工的会话），经状态机 `assembly_failed` 事件落盘，不借 `start_rejected`（F004 design §3）
 */
export const CORE_FAILURE_CODES = [
  'start_interrupted', 'interrupted', 'unreachable', 'missing_source', 'unreadable_source', 'verify_session_reuse', 'delivery_unknown',
  // F016：只追加。测试轨装配到实现轨来源 / `dispatch.policy` 拒绝（子码与原因进 `failure_detail`），都是交付前段 Core 自有码。
  'track_violation', 'policy_denied',
  // F011：作用域不可写（正在关闭 / 已关闭 / 已归档 / 已结束，原因进 `failure_detail`）；F014：摘要派工的旧会话不可用。只追加。
  'scope_closing', 'session_unavailable', 'workspace_unavailable', 'scratch_unavailable', 'tier_unsupported', // F012：项目主目录不可用 / 项目记录读不到；F043：草稿目录不可用；F052：目标执行器不支持作用域当前审批档（执行器描述 `unsupported_tiers`）——原因都进 `failure_detail`
] as const
export type CoreFailureCode = (typeof CORE_FAILURE_CODES)[number]

/** 交付前段 Core 自有码（`CoreFailureCode` 的子集，经状态机 `assembly_failed` 落盘）：F004 的装配失败 + F016 的轨道与 policy（F052 起含 `tier_unsupported`）。 */
export type AssemblyFailureCode = Extract<CoreFailureCode, 'missing_source' | 'unreadable_source' | 'verify_session_reuse' | 'track_violation' | 'policy_denied' | 'scope_closing' | 'session_unavailable' | 'workspace_unavailable' | 'scratch_unavailable' | 'tier_unsupported'>

/** BUG-20261009001：`failure_detail` 的长度上限（字）——原因只为呈现，超长的诊断留在日志里。 */
export const FAILURE_DETAIL_MAX = 500

/** Dispatch 的 `failure_code`：Core 自有码，或沿用 F002 的失败分类 / 同步拒绝码。 */
export type DispatchFailureCode = CoreFailureCode | ServiceRejection['code']

/**
 * `failure_code` 的全集（顺序固定）。存储层的 schema 由它生成；F002 新增失败码时，
 * core-storage 的类型对齐断言会让 typecheck 变红，而不是让新码在写入时被静默拒绝。
 */
export const DISPATCH_FAILURE_CODES = [
  'start_interrupted', 'interrupted', 'unreachable',
  ...FAILURE_CLASSES,
  'unsupported', 'session_busy', 'not_ready', 'not_deliverable', 'unknown_session', 'config_deleted',
  // F004：只追加、不改名，旧记录的取值仍在枚举内
  'missing_source', 'unreadable_source', 'verify_session_reuse',
  // F037：只追加
  'delivery_unknown',
  // F016 / F011 / F014 / F012：只追加
  'track_violation', 'policy_denied', 'scope_closing', 'session_unavailable', 'workspace_unavailable', 'scratch_unavailable', 'tier_unsupported', // F043 / F052 追加
] as const satisfies readonly DispatchFailureCode[]

/** F003 写入的 Dispatch 一律 `adoption = pending`；判定由 F004 交付（spec §8 Q-001）。 */
export type DispatchAdoption = 'pending' | 'adopted' | 'reworked' | 'redirected'

/** F004 的工作模式与装配引用词表：唯一来源在 `@qiaozhi/orkest-contracts`（T016，供 dispatch.policy 只读消费），这里原样再导出。 */
export { CONTEXT_DELIVERIES, CONTEXT_REF_KINDS, CONTEXT_ROLES, INDEPENDENCE_VERDICTS, WORK_MODES } from '@qiaozhi/orkest-contracts'
export type { ContextDelivery, ContextRefKind, ContextRole, IndependenceVerdict, WorkMode } from '@qiaozhi/orkest-contracts'
export type ModeSource = 'default' | 'user'

/** 一个来源的身份（覆盖里「去掉哪几项」也用它）。 */
export interface SourceKey {
  readonly kind: ContextRefKind
  readonly id: string
}

export type ContextRef = ContextRefView

/** 用户覆盖：收窄 = 去掉某几项；扩大 = 改为讨论模式的范围「整个 Room」（spec FR-003）。 */
export interface ContextOverride {
  readonly removed: readonly SourceKey[]
  readonly expanded: boolean
}

export type OverrideDirection = 'narrowed' | 'expanded' | 'both'

/** 派工时的上下文策略快照（F004 design §3）；`overridden` 只描述范围覆盖，改模式只记 `mode_source`。 */
export interface ContextPolicy {
  readonly mode: WorkMode
  readonly mode_source: ModeSource
  readonly overridden: boolean
  readonly override?: ContextOverride
  readonly direction?: OverrideDirection
}

/** 验证派工的独立性结论与判定依据（spec FR-005 / DR-003）：即契约里的只读视图。 */
export type Independence = IndependenceView

/** 触发消息正文里经粘贴进入的区间（UTF-16 偏移，左闭右开），不存正文（spec FR-007）。 */
export interface PasteMark {
  readonly start: number
  readonly end: number
}

export interface Dispatch extends DispatchF014Fields, DispatchF012Fields {
  readonly dispatch_id: string
  readonly room_id: string
  readonly task_id?: string
  /** F005 追加 member_recommended / coordinator_recommended。 */
  readonly origin: DispatchOrigin
  readonly source_message_id?: string
  readonly target_participant_id: string
  readonly combo_snapshot: Readonly<Record<string, string>>
  readonly instruction: string
  /** `FR-006` 来源清单：进入 prompt 的 RoomMessage id 与 Task id，按顺序。 */
  readonly context_sources: readonly string[]
  readonly adoption: DispatchAdoption
  readonly state: DispatchState
  readonly idempotency_key: string
  readonly created_at: string
  readonly submitted_at?: string
  readonly settled_at?: string
  readonly failure_code?: DispatchFailureCode
  readonly failure_detail?: string // BUG-20261009001：执行器同步拒绝原因（截断至 FAILURE_DETAIL_MAX），optional 不回填
  // ---- F004（全部 optional：F003 历史派工没有它们，读取时不回填，静默失效清单 #2 / #7）
  /** 提交时写入。 */
  readonly mode?: WorkMode
  readonly mode_source?: ModeSource
  readonly context_policy?: ContextPolicy
  /** 仅验证模式：提交时指定的被验证派工。 */
  readonly subject_dispatch_id?: string
  readonly paste_marks?: readonly PasteMark[]
  /** 交付时算出（先写 handing_off intent，再随 submitted 落盘）。 */
  readonly context_refs?: readonly ContextRef[]
  readonly independence?: Independence
  readonly context_manual?: boolean
  /** 检视或检视交接摘要投递时冻结的扩大上下文事实，含复用会话和交接摘要带入的上下文。 */
  readonly review_context_expanded?: boolean
  // ---- F005（全部 optional；历史派工不回填 origin / recommendation / recommendation_outcome，静默失效清单 #7）
  readonly parent_dispatch_id?: string
  readonly recommendation?: DispatchRecommendation
  readonly recommendation_outcome?: RecommendationOutcome
  /** 排期：真实额度重置时间。 */
  readonly not_before?: string
  /** 交付时装配的协作元信息快照（先写 handing_off intent，再随 submitted 落盘，DQ-022）。 */
  readonly collab_meta_snapshot_id?: string
  /** proposed → pending_start 的时刻（时间线的启动事实取它）。 */
  readonly confirmed_at?: string
  readonly schedule_check?: ScheduleCheck
  readonly postponed_from?: string
  // ---- F033（ADR-0013；全部 optional，历史派工不回填，静默失效清单 #2 / #7）。提交时写入，先入 send / 确认的 intent（#12）。
  /** 行为档案 id（内置 = `builtin:<行为>`）。 */
  readonly behavior_profile_id?: string
  /** 提交时的原语快照：插件卸载后历史仍能说清当时给了什么。 */
  readonly primitives_snapshot?: PrimitivesSnapshot
  /** 所属行为组合实例（`bci:<首个派工 id>`）、节点与定义版本：记录为准，实例状态由派工派生。 */
  readonly behavior_combo_instance_id?: string
  readonly behavior_node_id?: string
  readonly behavior_combo_def_version?: string
  /** F033 T039：检视对象为文件路径（相对工作区；检视作为开发实例的起点）。 */
  readonly subject_paths?: readonly string[]
  /** F033 T042：指令来自成员草稿（目标是检视时记，「这次给了它什么」注明来源）；先入确认 intent。 */
  readonly instruction_origin?: 'member_draft'
  /** F033 `FR-018`（D-024）：用户确认已知悉这次失败的时间；只对 failed 派工写，不改写状态与失败码，派生时按已结束计。 */
  readonly failure_acknowledged_at?: string
  /** F018（DR-003）：交付时取的任务审批档；先写 `handing_off` intent（#12），历史派工不回填（#7）。 */
  readonly approval_tier_snapshot?: ApprovalTier
  // ---- F016（全部 optional，历史派工不回填，#2 / #7）。归属字段随 `ComboAssignment` 先入 send / 确认的 intent（#12 / #23）。
  /** 轨道：由所属行为组合实例的定义节点派生并冻结（不是行为原语；只有「验证」的节点带轨道）。 */
  readonly track?: 'impl' | 'test'
  /** 「验证」实例绑定的开发实例：实例首派记录，后续节点沿出边继承。 */
  readonly behavior_bound_instance_id?: string
  /** 执行节点的具名结果：插件核对原始工具事件后经 Core `recordOutcome` 写入（不来自成员 handoff）；实例推进只读它。 */
  readonly node_outcome?: {
    readonly outcome: EdgeOutcome; readonly source: 'evidence_check'; readonly check_ref: string; readonly recorded_at: string
    /** 逐条命令结论（F016-CODE-073，optional：早于它的结果没有，不回填）。 */
    readonly detail?: readonly CommandOutcomeDetail[]
  }
  /** 随派工下发的 Finding（id 与冻结文本）：只经能力推荐 / 补附写入，确认时可整条移除，离开 proposed 后不可变；交付时由 Core 渲染为独立段。 */
  readonly finding_brief?: { readonly ids: readonly string[]; readonly text: string }
  /** 推荐的目标由 Core 按缺省目标规则选取（草稿据此提示核对，DOC-026）。 */
  readonly target_defaulted?: true
  /** F016 T014：测试轨派工与绑定开发实例里同执行组合的实现派工（不阻断，「这次给了它什么」注记；先写 intent）。 */
  readonly cross_track_same_combo?: readonly string[]
}

/** ExecutionRef 观测状态（有意不用 `idle`；新增 `interrupted`，F003 design §3）。 */
export type ObservedState =
  | 'starting'
  | 'running'
  | 'waiting_approval'
  /** F008 FR-006：执行器在等对提问的作答（在飞；有待审批时优先 waiting_approval，spec §5）。 */
  | 'waiting_input'
  | 'completed'
  | 'failed'
  | 'stopped'
  | 'interrupted'
  | 'unknown'

export interface ExecutionRef extends ExecutionF014Fields, ExecutionF043Fields {
  readonly execution_id: string
  readonly dispatch_id: string
  readonly sequence: number
  readonly executor_id: string
  readonly runtime_id: string
  readonly executor_session_id: string
  readonly observed_state: ObservedState
  readonly cold_start: boolean
  readonly started_at?: string
  readonly ended_at?: string
  readonly last_observed_at: string
  readonly first_visible_event_at?: string
  readonly answer_digest?: string
  readonly context_provenance?: 'complete' | 'incomplete'
  readonly rotated_from_session_id?: string
  // ---- F005（DR-007）：本次执行实际可用的宿主工具（去前缀）；缺省 = 未知（历史执行不回填）。
  readonly host_tools_available?: readonly string[]
  readonly host_tools_unavailable_reason?: 'session_predates' | 'cli_rejected' | 'stub_unavailable'
  /** F040 FR-011：宿主工具经回答末尾的交接块提交（OpenCode 2.x）；缺省 = 工具通道。回答投影据此剔除交接块。 */
  readonly host_tools_channel?: 'text_block'
  // ---- F040-CODE-006：适配器对该轮交接块的结论（`orkest/handoff-block`），rejected 时带原因原文（不含正文）。回答投影只依据它剔除 / 提示、不重判；缺省 = 没有结论，正文原样。
  readonly handoff_block_verdict?: 'accepted' | 'rejected' | 'none'
  readonly handoff_block_reason?: string
  // ---- F040-CODE-027：该轮发出前查到的、用户在 OpenCode 里为本项目保存的「总是允许」（只含影响审批的动作）或读不出的原因（未知，不阻塞）；
  // 缺省 = 没查（非 OpenCode 或 F040 之前）或查到没有。来自事件 `orkest/saved-allow-rules`，Room 在该执行下方提示一行。
  readonly saved_allow_rules?: readonly { readonly action: string; readonly resource: string }[]
  readonly saved_allow_unknown?: string
  readonly stop_cause?: StopCause // F035 FR-007（DR-001）：dsh_archive = dsh 会话归档停止，optional 不回填
}

/** 执行被停止的原因（F035）：目前只区分「被 dsh 归档停止」。 */
export type StopCause = 'dsh_archive'

/** 可恢复 operation 的种类（design §3）。`steer` 每个目标一条，指向消息、目标成员与其当前 Dispatch（DR-011）。 */
/** F011：追加 `lifecycle`（生命周期操作，DR-008；只追加）。 */
export type OperationKind = 'send' | 'dispatch_start' | 'steer' | 'stop' | 'approval' | 'reconcile' | 'input_answer' | 'lifecycle'

export type OperationState = 'pending' | 'settled' | 'failed'

/**
 * 可恢复 operation（design §3 `operations` 表）。关联 ref 按种类取用：`send` 带 room / message，
 * `dispatch_start` / `stop` 带 dispatch，`steer` 带 message + 目标成员 + 当前 Dispatch，
 * `approval` 与 `input_answer`（F008 IR-004）带 dispatch + execution，`reconcile` 可不带任何 ref（本次启动的汇总）。
 */
export interface Operation {
  readonly operation_id: string
  readonly kind: OperationKind
  readonly state: OperationState
  readonly phase?: string
  readonly room_id?: string
  readonly message_id?: string
  readonly participant_id?: string
  readonly dispatch_id?: string
  readonly execution_id?: string
  /** 意图快照（含全部预分配 id）；结构随 kind 变化，由服务层解释。 */
  readonly intent?: unknown
  /** 结算结果或 typed failure 的码（如 `delivered`、`delivery_unknown`、`expired`）。 */
  readonly outcome?: string
  readonly created_at: string
  readonly settled_at?: string
  /**
   * F007-CODE-020（optional，历史记录不回填）：已结算为 `delivered` 的引导事后被执行器拒收——ACP 族的引导回执晚于
   * `steer()` 返回。`outcome` 不改写（结算只生效一次），这两个字段只追加「后来被拒」的事实；续派上下文不再把它算作
   * 该会话已看过的消息，活动副栏显示「引导未送达」。
   */
  readonly delivery_revoked_at?: string
  readonly delivery_revoked_reason?: string
}
