/**
 * F016 — Core 侧的验收结论上报（spec `DR-005` / `IR-004`；design §3 `acceptance_reports`）。
 *
 * 插件（Evidence）只经 Core 的上报入口写这张表，从不写 Dispatch；只追加、不改写。采纳判定读全部 accepted 上报的
 * `covered_dispatch_ids` 之并集（粘滞），Room 时间线据它出验收结论事件行。
 */
// 词表随记录类型一起由 core-domain 转出，core-storage 只依赖 core-domain（同 F015）。
export { CLAIM_PROPOSAL_KINDS, EVIDENCE_FIELDS, EVIDENCE_REJECTIONS, EXECUTE_FAILURE_CLASSES, FINDING_SEVERITIES, FINDING_UPDATE_STATES } from '@qiaozhi/orkest-contracts'

/** `HandoffSuggestion.evidence.rejected[].field` 的取值：各字段与整体（`evidence`）。 */
export const EVIDENCE_REJECT_FIELDS = ['evidence', 'findings', 'finding_updates', 'claim_results', 'claim_proposals', 'commands', 'failure_class'] as const

export const ACCEPTANCE_VERDICTS = ['accepted', 'rejected'] as const
export type AcceptanceVerdict = (typeof ACCEPTANCE_VERDICTS)[number]

export interface AcceptanceReport {
  /** `acr_` + H(owner_capability, source_acceptance_id)（确定性，#8）。 */
  readonly id: string
  readonly task_id: string
  readonly verdict: AcceptanceVerdict
  readonly covered_dispatch_ids: readonly string[]
  /** 插件侧 Acceptance 记录的 id。 */
  readonly source_acceptance_id: string
  readonly owner_capability: string
  readonly reported_at: string
  /** 插件侧做出该结论的时刻（F016-CODE-029：重报晚于决定，时间线按它排序；旧记录没有，按 reported_at）。 */
  readonly decided_at?: string
  /** 用户写的说明（事件行展示用）。 */
  readonly note?: string
}
