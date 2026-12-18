/**
 * F016 T029 — 插件内部服务 `orkestEvidence`：验收视图的读与用户动作（浏览器经本插件自己的 Remote 门面 `remote.ts` 调它）。
 * 存储域打开之后才提供；Core 侧的能力入口（推荐、验收上报、读视图）经 `orkestCapabilityApi`。v0.1 单用户：查看者固定 `user`。
 */
import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'

import { decideAcceptance } from './acceptance.ts'
import type { DecideAcceptanceInput } from './acceptance.ts'
import { approveProposal, createClaim, markNotApplicable, modifyClaim, rejectProposal, withdrawClaim } from './claims.ts'
import type { CreateClaimInput, DecideProposalInput, ModifyClaimInput, ReasonedChangeInput } from './claims.ts'
import { dismissFinding, markFindingResolved, reopenFinding } from './findings.ts'
import { sendFindings, verifyFindingBrief } from './findings-send.ts'
import type { SendFindingsInput } from './findings-send.ts'
import { addUserNote } from './links.ts'
import type { EvidenceRejection, EvidenceRuntime } from './runtime.ts'
import { isRejection } from './runtime.ts'
import { attachDispatchEvidence, designVerification, markSeen, startReview } from './user-actions.ts'
import type { AttachDispatchInput, DesignVerificationInput, StartReviewInput } from './user-actions.ts'
import type { AcceptanceRecord, ClaimProposalRecord, ClaimRecord, ClaimRevisionRecord, EvidenceLinkRecord, FindingEventRecord } from './schema.ts'
import { acceptanceViewOf } from './view.ts'
import type { AcceptanceView } from './view.ts'
import type { CapabilityApiLike } from './wiring.ts'

export const EVIDENCE_SERVICE = 'orkestEvidence'
const VIEWER = 'user'

/** `CapabilityApiLike` 的全部方法（编译期核对没有漏）。 */
const API_METHODS = [
  'dispatchesOf', 'dispatchView', 'proposeForCapability', 'amendProposed', 'recordOutcome', 'reportAcceptance', 'declaredEvidenceOf', 'listEvidenceDeclared', 'executionCalls', 'artifactDispatchOf',
] as const satisfies readonly (keyof CapabilityApiLike)[]
type MissingApiMethod = Exclude<keyof CapabilityApiLike, (typeof API_METHODS)[number]>
const allApiMethods: [MissingApiMethod] extends [never] ? true : MissingApiMethod = true

/**
 * 把 Core 能力入口（`orkestCapabilityApi`，绑定本插件 `apply` ctx 的代理）钉成**普通对象上的转发闭包**。Cordis 经代理把本服务交给调用方，
 * 方法返回值与服务属性里的服务都会被重绑到调用方的 ctx（`createShadowMethod` → `getTraceable`）：浏览器经网关调 Remote 时，Core 按调用方
 * fiber 判 owner 就成了网关，入口一律 `capability_unsupported`（T033 e2e 暴露）。普通对象不是服务，不被重绑；闭包里调的仍是原代理。
 */
function pinned(api: CapabilityApiLike): CapabilityApiLike {
  void allApiMethods
  const out: Record<string, unknown> = {}
  for (const name of API_METHODS) out[name] = (...args: unknown[]) => (api[name] as (...a: unknown[]) => unknown)(...args)
  return out as unknown as CapabilityApiLike
}

export class OrkestEvidence extends Service {
  // TS private 而不是 #：Cordis 把服务以代理交给调用方，代理上访问 # 私有成员会抛 TypeError。
  private readonly rt: EvidenceRuntime
  /** Core 能力入口的钉住版（见 {@link pinned}）。 */
  private readonly core: CapabilityApiLike
  private readonly onTaskChanged: (taskId: string) => void

  constructor(ctx: Context, deps: { readonly rt: EvidenceRuntime; readonly api: CapabilityApiLike; readonly onTaskChanged?: (taskId: string) => void }) {
    super(ctx, EVIDENCE_SERVICE)
    this.rt = deps.rt
    this.core = pinned(deps.api)
    this.onTaskChanged = deps.onTaskChanged ?? (() => {})
  }

  /** 动作之后：按入参或所涉记录找到任务，通知验收进度重算。 */
  private async changed<T>(input: object, result: Promise<T>): Promise<T> {
    const r = await result
    const i = input as { taskId?: string; claimId?: string; findingId?: string; proposalId?: string }
    const store = this.rt.store
    const taskId = i.taskId ?? (i.claimId === undefined ? undefined : store.get('claims', i.claimId)?.task_id)
      ?? (i.findingId === undefined ? undefined : store.get('findings', i.findingId)?.task_id)
      ?? (i.proposalId === undefined ? undefined : store.get('claim_proposals', i.proposalId)?.task_id)
      ?? (r !== null && typeof r === 'object' ? (r as { task_id?: string }).task_id : undefined)
    if (taskId !== undefined) this.onTaskChanged(taskId)
    return r
  }

  verifyFindingBrief(taskId: string, brief: { ids: readonly string[]; text: string }, versions?: Readonly<Record<string, number>>): boolean {
    return verifyFindingBrief(this.rt, taskId, brief, versions)
  }

  async view(input: { readonly taskId: string }): Promise<AcceptanceView | EvidenceRejection> {
    const views = await this.core.dispatchesOf(input.taskId)
    return isRejection(views) ? views : acceptanceViewOf(this.rt, input.taskId, views, VIEWER)
  }

  createClaim(input: CreateClaimInput): Promise<ClaimRecord | EvidenceRejection> { return this.changed(input, createClaim(this.rt, input)) }
  modifyClaim(input: ModifyClaimInput): Promise<ClaimRevisionRecord | EvidenceRejection> { return this.changed(input, modifyClaim(this.rt, input)) }
  withdrawClaim(input: ReasonedChangeInput): Promise<ClaimRevisionRecord | EvidenceRejection> { return this.changed(input, withdrawClaim(this.rt, input)) }
  markNotApplicable(input: ReasonedChangeInput): Promise<ClaimRevisionRecord | EvidenceRejection> { return this.changed(input, markNotApplicable(this.rt, input)) }
  approveProposal(input: DecideProposalInput): Promise<ClaimRevisionRecord | EvidenceRejection> { return this.changed(input, approveProposal(this.rt, input)) }
  rejectProposal(input: DecideProposalInput): Promise<ClaimProposalRecord | EvidenceRejection> { return this.changed(input, rejectProposal(this.rt, input)) }
  addNote(input: { readonly claimId: string; readonly text: string; readonly requestId: string }): Promise<EvidenceLinkRecord | EvidenceRejection> { return this.changed(input, addUserNote(this.rt, input)) }
  attachDispatch(input: AttachDispatchInput): Promise<EvidenceLinkRecord | EvidenceRejection> { return this.changed(input, attachDispatchEvidence(this.rt, this.core, input)) }
  startReview(input: StartReviewInput): Promise<{ readonly dispatch_id: string } | EvidenceRejection> { return this.changed(input, startReview(this.rt, this.core, input)) }
  designVerification(input: DesignVerificationInput): Promise<{ readonly dispatch_id: string } | EvidenceRejection> { return this.changed(input, designVerification(this.rt, this.core, input)) }
  sendFindings(input: SendFindingsInput): Promise<{ readonly dispatch_id: string; readonly room_id: string } | EvidenceRejection> { return this.changed(input, sendFindings(this.rt, this.core, input)) }
  resolveFinding(input: { readonly findingId: string; readonly requestId: string; readonly note?: string }): Promise<FindingEventRecord | EvidenceRejection> { return this.changed(input, markFindingResolved(this.rt, input)) }
  dismissFinding(input: { readonly findingId: string; readonly requestId: string; readonly reason: string }): Promise<FindingEventRecord | EvidenceRejection> { return this.changed(input, dismissFinding(this.rt, input)) }
  reopenFinding(input: { readonly findingId: string; readonly requestId: string }): Promise<FindingEventRecord | EvidenceRejection> { return this.changed(input, reopenFinding(this.rt, input)) }
  decideAcceptance(input: DecideAcceptanceInput): Promise<AcceptanceRecord | EvidenceRejection> { return this.changed(input, decideAcceptance(this.rt, this.core, input)) }
  markSeen(input: { readonly taskId: string }): Promise<void> { return markSeen(this.rt, { taskId: input.taskId, viewer: VIEWER }) }
}
