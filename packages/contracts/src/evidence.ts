/**
 * F016 — `handoff` 的 `evidence` 参数（design §4「`handoff` 的 `evidence` 参数」）。Core 只校验形状与上限并原样落在
 * `HandoffSuggestion.evidence`；锚点、主张归属等语义由 Evidence 插件校验。成员只能照抄指令或协作元信息里出现过的标识（DOC-002）。
 */

export const FINDING_SEVERITIES = ['blocking', 'major', 'minor', 'info'] as const
export type FindingSeverity = (typeof FINDING_SEVERITIES)[number]

/** 成员可回的 Finding 状态（`resolved` 只对冷启动检视生效，其余由插件降为附注）。 */
export const FINDING_UPDATE_STATES = ['acknowledged', 'fixed', 'disputed', 'resolved'] as const
export type FindingUpdateState = (typeof FINDING_UPDATE_STATES)[number]

export const CLAIM_PROPOSAL_KINDS = ['create', 'modify', 'withdraw', 'not_applicable'] as const
export type ClaimProposalKind = (typeof CLAIM_PROPOSAL_KINDS)[number]

/** 执行成员给的失败分类（执行派工才收）。 */
export const EXECUTE_FAILURE_CLASSES = ['impl_error', 'test_error', 'env_error', 'design_defect'] as const
export type ExecuteFailureClass = (typeof EXECUTE_FAILURE_CLASSES)[number]

export interface EvidenceFindingInput {
  readonly severity: FindingSeverity
  readonly body: string
  readonly claim_id?: string
  /** `artifact:<id>@<rev>`（协作元信息 `subject_outputs` 里的引用）。 */
  readonly artifact?: string
  readonly path?: string
  readonly lines?: { readonly side?: 'old' | 'new'; readonly start: number; readonly end: number }
}

export interface EvidenceFindingUpdate {
  readonly id: string
  readonly state: FindingUpdateState
  readonly note?: string
  /** 修复所在的新 revision（`artifact:<id>@<rev>`）。 */
  readonly revision?: string
}

export interface EvidenceClaimResult {
  readonly claim_id: string
  readonly rev: number
  readonly result: 'pass' | 'fail'
  readonly argument?: string
  readonly refs?: readonly string[]
}

export interface EvidenceClaimProposal {
  readonly kind: ClaimProposalKind
  readonly claim_id?: string
  readonly text?: string
  readonly reason: string
}

export interface EvidenceCommand {
  readonly command: string
  readonly purpose?: string
  readonly claim_ids?: readonly string[]
}

export interface HandoffEvidence {
  readonly findings?: readonly EvidenceFindingInput[]
  readonly finding_updates?: readonly EvidenceFindingUpdate[]
  readonly claim_results?: readonly EvidenceClaimResult[]
  readonly claim_proposals?: readonly EvidenceClaimProposal[]
  readonly commands?: readonly EvidenceCommand[]
  readonly failure_class?: { readonly class: ExecuteFailureClass; readonly reason: string }
}

/** `evidence` 下的字段（`evidence` 本身 = 整体被拒时的位置）。 */
export const EVIDENCE_FIELDS = ['findings', 'finding_updates', 'claim_results', 'claim_proposals', 'commands', 'failure_class'] as const
export type EvidenceField = (typeof EVIDENCE_FIELDS)[number]

/** Core 受理时的拒绝码（只追加）。`over_limit`：超出条数上限的条目合并为一条（`index` = 第一条超限的下标，F016-CODE-044）。 */
export const EVIDENCE_REJECTIONS = ['invalid_shape', 'commands_not_allowed', 'failure_class_not_allowed', 'no_task', 'over_limit'] as const
export type EvidenceRejectionCode = (typeof EVIDENCE_REJECTIONS)[number]

/** 一次 `handoff` 调用的 `evidence` 受理结果（记在 `HandoffSuggestion.evidence`）。 */
export interface DeclaredEvidence {
  /** 通过形状与节点校验的条目（语义——锚点、主张归属——由 Evidence 插件校验）。 */
  readonly accepted: HandoffEvidence
  readonly rejected: readonly { readonly field: EvidenceField | 'evidence'; readonly index?: number; readonly reason: EvidenceRejectionCode }[]
}

/** 执行终态后、受理处理完：该执行有建议带收下的 evidence（且有任务）时发（进程内，只作通知；对账见 `listEvidenceDeclared`）。 */
export const EVIDENCE_DECLARED_EVENT = 'orkest/evidence-declared'

export interface EvidenceDeclaredEvent {
  readonly execution_id: string
  readonly dispatch_id: string
  readonly task_id: string
  /** 带收下 evidence 的建议（按 call_seq）。 */
  readonly suggestion_ids: readonly string[]
}

/** 一次 `handoff` 调用的动作与收下的 evidence（插件按 call_seq 依次处理，与建议的 verdict 无关；没有收下条目时 evidence 为空）。 */
export interface DeclaredEvidenceCall {
  readonly suggestion_id: string
  readonly call_seq: number
  readonly action: string
  readonly verdict: 'accepted' | 'rejected' | 'superseded' | 'lapsed'
  readonly evidence: HandoffEvidence
}
