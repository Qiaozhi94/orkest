/**
 * F018 审批应答与批量的对外类型（design §4「Core Service API」；spec FR-005 / FR-006 / IR-003）。
 */
import type { ApprovalSubject } from '@qiaozhi/orkest-contracts'

/** 审批卡上的动作（四选一）；缺省等于 `once`。 */
export type ApprovalActionInput =
  | { readonly kind: 'once' }
  /** 记住此规则（本项目）：复合命令按段，单条最多 5 条，从不保存整个工具。 */
  | { readonly kind: 'remember'; readonly rules: readonly { readonly tool: string; readonly pattern: string }[] }
  /** 总是允许（本次派工）。 */
  | { readonly kind: 'grant_dispatch' }
  /** 允许，并把本任务切到自动档。 */
  | { readonly kind: 'upgrade_task_to_auto' }

/** 单次应答：目标执行由调用方显式给出（不再按派工推断最新执行）。 */
export interface AnswerApprovalInput {
  readonly executionId: string
  readonly requestId: string
  readonly decision: 'allow' | 'deny'
  readonly action?: ApprovalActionInput
}

/** 批量范围：当前 Room，或全部任务（可选按 taskIds / items 进一步限定快照范围，F056-CODE-001 / 023）。 */
export type ApprovalBatchScope =
  | { readonly roomId: string; readonly items?: readonly { readonly executionId: string; readonly requestId: string }[] }
  | { readonly all: true; readonly taskIds?: readonly string[]; readonly items?: readonly { readonly executionId: string; readonly requestId: string }[] }

/** 批量快照里的一项（按执行与请求逐项绑定）。 */
export interface ApprovalBatchItem {
  readonly executionId: string
  readonly sessionId: string
  readonly requestId: string
  readonly dispatchId: string
  readonly roomId: string
  /** 所属任务（独立 Room 没有）；跨任务批量的二次确认据此列出所属任务。 */
  readonly taskId?: string
  readonly subject?: ApprovalSubject
  /** 来问原因（`red_line` / `no_rule` / `missing_subject` …）。 */
  readonly askReason?: string
  readonly redLineId?: string
  /** 命中红线的显示名（确认框逐项写明；红线已被删掉时缺省）。 */
  readonly redLineLabel?: string
  /** 派工的组合快照：跨任务批量时界面手里没有别的 Room 的派工，成员名据此给出（F018-CODE-005）。 */
  readonly combo?: Readonly<Record<string, string>>
}

export interface ApprovalBatchPreview {
  readonly ok: true
  /** 绑定这份快照：应答只处理它的子集。 */
  readonly token: string
  readonly items: readonly ApprovalBatchItem[]
}

export interface ApprovalBatchInput {
  readonly token: string
  readonly items: readonly { readonly executionId: string; readonly requestId: string }[]
  readonly decision: 'allow' | 'deny'
}

/**
 * 逐项结果：`answered` 本次已回送；`already_answered` 之前已被应答（人工 / 自动 / 另一次批量），本次未生效；
 * `expired` 已不在待答（执行结束、重启作废）；`execution_changed` 该会话已换了新的执行；`not_in_snapshot` 不在确认的清单里；
 * `rejected` 其余拒绝（执行器离线、不支持审批转交、回送失败），`message` 写明原因。
 */
export type ApprovalBatchOutcome = 'answered' | 'already_answered' | 'expired' | 'execution_changed' | 'not_in_snapshot' | 'rejected'

export interface ApprovalBatchItemResult {
  readonly executionId: string
  readonly requestId: string
  readonly outcome: ApprovalBatchOutcome
  /** 生效的决定（`already_answered` 时是第一次的决定）。 */
  readonly decision?: 'allow' | 'deny'
  readonly operationId?: string
  readonly message?: string
}

export interface ApprovalBatchResult {
  readonly ok: true
  readonly results: readonly ApprovalBatchItemResult[]
}
