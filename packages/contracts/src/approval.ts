/**
 * F018 审批策略的契约词表（spec IR-001 / IR-002 / IR-004；design §4「Executor Contract」「档位的端到端传递」）。
 *
 * - 审批档是**任务**的属性，交付时读一次，同一个值依次带进 `takeover` / start / continue（IR-004）；
 *   缺省一律按 {@link DEFAULT_APPROVAL_TIER}（`standard`）解读，不回填历史（DR-001 / DR-003）。
 * - 调用摘要 {@link ApprovalSubject} 由各适配器归一后填进 `approval_request.subject`，供规则匹配与留痕按
 *   `call_id` 关联（IR-001）；字段取不到就不填，不猜。
 */

/** 审批档：严格 / 标准 / 自动（spec FR-001）。 */
export type ApprovalTier = 'strict' | 'standard' | 'auto'

/** {@link ApprovalTier} 的全集（顺序固定：从严到宽）。 */
export const APPROVAL_TIERS = ['strict', 'standard', 'auto'] as const satisfies readonly ApprovalTier[]

/** 旧任务、旧会话及执行器请求缺档时的回退（F018 DR-001）。 */
export const DEFAULT_APPROVAL_TIER: ApprovalTier = 'standard'

/** 未配置时，新建任务与独立会话写入的审批档。 */
export const DEFAULT_NEW_APPROVAL_TIER: ApprovalTier = 'auto'

/**
 * 调用时 cwd 的来源（design §4 表）：`reported` = 请求自带（Codex）；`per_command` = 每条命令都从工作区起跑、
 * cwd 即工作区（Claude 开 `CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR` 后）；`unknown` = 跨调用保持、无从得知。
 */
export type ApprovalCwdSource = 'reported' | 'per_command' | 'unknown'

/** {@link ApprovalCwdSource} 的全集（顺序固定）。 */
export const APPROVAL_CWD_SOURCES = ['reported', 'per_command', 'unknown'] as const satisfies readonly ApprovalCwdSource[]

/**
 * 审批请求的归一化调用摘要（IR-001）。字段名与 operation intent 落盘的 `subject` 同形（snake_case），
 * 适配器填写、Core 原样落盘，不做二次改名。
 */
export interface ApprovalSubject {
  /** 工具名（执行器原样，带宿主前缀的由 Core 记协议错误，design §5.8）。 */
  readonly tool: string
  /** 工具调用 id：与会话日志里 `tool_use.callId` 同一个值，留痕据此关联（design §4 Event / Trace）。 */
  readonly call_id?: string
  /** 命令原文（shell 类）。 */
  readonly command?: string
  /** 涉及的路径（编辑类；绝对路径原样，相对路径按 `cwd` 解析）。 */
  readonly paths?: readonly string[]
  /** 访问的域名（网络类）。 */
  readonly domain?: string
  readonly cwd?: string
  readonly cwd_source: ApprovalCwdSource
}

/** `takeover` 的可选入参（IR-004）：缺省 = 按所有权记录里的启动档拉起（只为对账 / 探测而接管）。 */
export interface TakeoverOptions {
  readonly approvalTier?: ApprovalTier
  /** F055：Core 交付已取得准入占位时透传操作 ID，执行器共享层复用而不重复记账。 */
  readonly admissionOperationId?: string
  /** F055：启动对账只读接管标记——不开启新轮次，允许在对账期间取回已在途执行。 */
  readonly readonlyForReconcile?: boolean
}
