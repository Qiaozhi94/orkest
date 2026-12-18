/**
 * F016 T029 — 验收视图 Remote 的边界类型（Typert 要求从公开的非根类型子路径导出；同 F015 `artifact/src/types.ts`）。
 * 浏览器只做类型导入（静默失效 #5）。
 * @module @qiaozhi/orkest-evidence/types
 */
export type { AcceptanceView, ClaimView, EvidenceRowView, FindingView } from './view.ts'
export type { CreateClaimInput, DecideProposalInput, ModifyClaimInput, ReasonedChangeInput } from './claims.ts'
export type { DecideAcceptanceInput } from './acceptance.ts'
export type { SendFindingsInput } from './findings-send.ts'
export type { AttachDispatchInput, DesignVerificationInput, StartReviewInput } from './user-actions.ts'
export type { EvidenceRejection } from './runtime.ts'

/** 插件服务尚未就绪（存储域未打开或插件正在启动）。 */
export interface EvidenceNotReady {
  readonly ok: false
  readonly code: 'not_ready'
  readonly message: string
}

/** 用户动作的结果：成功只回 id（浏览器随后重读视图），失败原样带拒绝码与说明。 */
export type EvidenceActionResult = { readonly ok: true; readonly id?: string; readonly roomId?: string } | { readonly ok: false; readonly code: string; readonly message: string }

export interface NoteInput { readonly claimId: string; readonly text: string; readonly requestId: string }
export interface FindingResolveInput { readonly findingId: string; readonly requestId: string; readonly note?: string }
export interface FindingDismissInput { readonly findingId: string; readonly requestId: string; readonly reason: string }
export interface FindingReopenInput { readonly findingId: string; readonly requestId: string }
export interface TaskInput { readonly taskId: string }
