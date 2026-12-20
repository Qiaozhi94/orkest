/**
 * F004 T016 — `dispatch.policy` 贡献点读取的只读契约（spec IR-003 / TR-002；system-design §3.4）。
 *
 * 工作模式、上下文引用与验证独立性的词表和视图类型在这里是唯一来源，core-domain 原样再导出；插件（F016 的 Evidence）
 * 只经本包读取派工的「组合 / 会话 / 冷启动 / 独立性 / 装配引用」，不得 value-import 实现（架构纪律三）。
 * 词表只追加、不改名（与存储枚举同口径，静默失效清单 #2）。
 */

/**
 * 行为（存储值；字段名沿用 `mode`）。F004 的六种工作模式之后只追加：F016 追加 `execute`（ADR-0013 决策 3）。
 */
export const WORK_MODES = ['discuss', 'plan', 'implement', 'verify', 'rework', 'research', 'execute'] as const
export type WorkMode = (typeof WORK_MODES)[number]

/** 装配引用的来源类型与角色（F004 design §3 / DQ-002）。F033 追加 `file`（检视对象为文件路径，只追加）。 */
export const CONTEXT_REF_KINDS = ['task', 'message', 'answer', 'collab_meta', 'instruction', 'file', 'command_plan', 'finding_brief', 'reference_repos'] as const
/**
 * F012 追加 `reference_repos`（项目的参考仓，不计必需来源）。
 * F016 追加 `command_plan`（执行的必需来源）与 `finding_brief`（随派工下发的 Finding 摘要）。`finding_brief` 不进任何行为档案或
 * 节点的必需来源，不能顶替 `verdict`（F016 文档检视 DOC-027，静默失效 #6）。
 */
/** F014 追加 `session_summary`：带摘要换会话后，新会话首次派工装配的交接摘要（固定角色，F014 design §5）。 */
export const CONTEXT_ROLES = ['goal', 'plan', 'history', 'result', 'verdict', 'instruction', 'collab_meta', 'command_plan', 'finding_brief', 'session_summary', 'reference_repos'] as const
/** 下发情况：本次渲染 / 已在会话中 / 可选来源不可读而略过。 */
export const CONTEXT_DELIVERIES = ['rendered', 'in_session', 'omitted'] as const
export type ContextRefKind = (typeof CONTEXT_REF_KINDS)[number]
export type ContextRole = (typeof CONTEXT_ROLES)[number]

/**
 * 「执行」能取证的执行器（F016 DQ-001：`spikes/command-evidence-probe/`）。会话日志里取得到 shell 命令原文与退出码、审批拒绝可经
 * Core 审批记录认出的执行器才在内；Codex 在 F016 T038 补跑真实派工（2026-10-09）后追加；dsh 原生在 F041 T021 按 R2-7 真实正文追加。Core 用它置灰输入框，Evidence 的 `dispatch.policy` 用它拒绝。
 */
export const COMMAND_EVIDENCE_EXECUTORS = ['claude-code', 'opencode', 'zcode', 'codex', 'dsh-native'] as const
export type ContextDelivery = (typeof CONTEXT_DELIVERIES)[number]

export interface ContextRefView {
  readonly kind: ContextRefKind
  /** 来源 id；`file` 类（F033 检视对象为文件路径）即工作区内的路径。 */
  readonly id: string
  readonly role: ContextRole
  readonly delivery: ContextDelivery
  /** 仅 `file` 类：交付时读取的内容摘要（SHA-256 hex），说清当时给的是哪个版本。 */
  readonly sha256?: string
  /** 仅指令：这条指令就是任务目标本身（F033 FR-006，新建任务首派）——渲染为「（即任务目标）」，目标只给一份。 */
  readonly goal_echo?: true
  /** 仅 `task` 类（F011 DR-005）：交付时冻结的目标版本；缺省读作 1（历史派工不回填）。 */
  readonly revision?: number
}

/** 验证独立性结论：上下文隔离且组合不同 / 隔离但组合相同（相关性注记）/ 上下文被扩大覆盖（ADR-0008 §4）。 */
export const INDEPENDENCE_VERDICTS = ['independent', 'correlated', 'degraded'] as const
export type IndependenceVerdict = (typeof INDEPENDENCE_VERDICTS)[number]

/** 独立性结论及其判定依据（F004 DR-003）。只证明「Core 没有把实现过程下发给验证者」。 */
export interface IndependenceView {
  readonly verdict: IndependenceVerdict
  readonly newSession: boolean
  readonly newParticipant: boolean
  readonly sameCombo: boolean
  readonly expanded: boolean
  readonly subjectDispatchId: string
}

/** 一次派工给 `dispatch.policy` 看的只读视图；F003 历史派工没有模式与独立性，缺省不回填。 */
export interface DispatchPolicyView {
  readonly dispatchId: string
  readonly mode?: WorkMode
  readonly comboRef?: string
  readonly executorSessionId?: string
  readonly coldStart?: boolean
  readonly independence?: IndependenceView
  readonly contextRefs: readonly ContextRefView[]
}

/**
 * F016（IR-001；design §4 `orkestPolicies`）：`dispatch.policy` 的判定入参——只含三个调用点（成员建议 / send 与推荐确认 / 交付前段）
 * 都存在的事实（DOC-001：建议时还没有目标参与者）。交付点另附该派工的只读视图。
 */
export type DispatchPolicyPoint = 'suggestion' | 'confirm' | 'delivery'

export interface DispatchPolicyInput {
  readonly point: DispatchPolicyPoint
  readonly behavior: WorkMode
  readonly comboRef: string
  /** 由 `comboRef` 解析的执行器 id。 */
  readonly executorId: string
  readonly taskId?: string
  /** 只在交付点有。 */
  readonly view?: DispatchPolicyView
}

/** 判定结果：只能放行或拒绝（不能放行 Core 已拒绝的派工）。`code` 是子码，进 `failure_detail` / 规则码文案。 */
export type DispatchPolicyResult = { readonly ok: true } | { readonly ok: false; readonly code: string; readonly text: string }


/**
 * F016 T040（IR-007；design §4「Core 读接口」）：能力（插件）只读的派工视图——插件只经它读 Core 派工事实，不 value-import Core（#5）。
 * 历史派工没有的字段缺省（不回填）。产出引用取 F015 的 OutputRef。
 */
export interface CapabilityDispatchView {
  readonly dispatchId: string
  readonly taskId?: string
  readonly roomId: string
  readonly mode?: WorkMode
  readonly state: string
  readonly origin: string
  readonly targetParticipantId: string
  readonly participantLabel: string
  readonly comboRef?: string
  readonly coldStart?: boolean
  /** F062：该派工运行在纯净的开发轨专职检视会话上（目标为 reviewer 且会话历史仅含 verify / session_summary，且未扩大覆盖）。 */
  readonly reviewerIsolated?: boolean
  /** 本轮检视或同会话此前的派工已扩大覆盖，独立验收不使用这轮结论。 */
  readonly reviewContextExpanded?: boolean
  readonly createdAt: string
  readonly submittedAt?: string
  readonly settledAt?: string
  readonly subjectDispatchId?: string
  /** 推荐派工由哪次派工的结算产生（fail 边补附 Finding 时按它找推荐，DOC-025）。 */
  readonly parentDispatchId?: string
  readonly independence?: IndependenceView
  /** 检视派工的结果（`verdictOf` 的派生值）。 */
  readonly verifyVerdict?: 'pass' | 'fail' | 'undetermined' | 'no_result'
  /** 随派工下发的 Finding id（`finding_brief.ids`）。 */
  readonly findingIds?: readonly string[]
  readonly comboInstanceId?: string
  readonly comboNodeId?: string
  readonly comboDefVersion?: string
  readonly track?: 'impl' | 'test'
  readonly nodeOutcome?: string
  readonly latestExecutionId?: string
  /** F016 T015：执行派工交付时装配的命令清单（取自 `context_refs` 里的清单引用；没有交付 / 不是执行时缺省）。 */
  readonly commandPlan?: readonly { readonly command: string; readonly purpose?: string; readonly claim_ids?: readonly string[] }[]
  /** 该派工的 OutputRef（F015；`sourcePath` 为工作区相对路径，旧记录缺省）。 */
  readonly outputRefs: readonly { readonly id: string; readonly targetRef: string; readonly title: string; readonly sourcePath?: string }[]
}
