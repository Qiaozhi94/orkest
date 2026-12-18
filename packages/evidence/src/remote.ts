/**
 * F016 T029 — `orkestEvidence` 的 Typert Remote 门面（浏览器：验收视图）。只做委派（逻辑在 `service.ts` 及各模块，node 测试直接覆盖）；
 * 带 TC39 装饰器，只进构建产物（同 F015 `artifact/src/remote.ts`）。插件服务在存储域打开之前不在：一律返回 `not_ready`，不抛错。
 * 动作只回确认（成功带 id），浏览器随后重读视图。能力入口（推荐、验收上报）在服务端经 Core 的 `orkestCapabilityApi`。
 * @module @qiaozhi/orkest-evidence/remote-facade
 */
import type { Context } from '@deepseek-ai/cordis'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'

import { EVIDENCE_SERVICE } from './service.ts'
import type { OrkestEvidence } from './service.ts'
import type {
  AcceptanceView, AttachDispatchInput, CreateClaimInput, DecideAcceptanceInput, DecideProposalInput, DesignVerificationInput, EvidenceActionResult, EvidenceNotReady,
  FindingDismissInput, FindingReopenInput, FindingResolveInput, ModifyClaimInput, NoteInput, ReasonedChangeInput, SendFindingsInput, StartReviewInput, TaskInput,
} from './types.ts'

const NOT_READY: EvidenceNotReady = { ok: false, code: 'not_ready', message: 'Evidence 插件尚未就绪（存储域未打开或插件正在启动）' }

/** 服务结果 → 确认：拒绝原样；成功取记录上的 id（或派工 id）。 */
function ack(r: unknown): EvidenceActionResult {
  if (r !== null && typeof r === 'object' && (r as { ok?: unknown }).ok === false) {
    const x = r as { code?: unknown; message?: unknown }
    return { ok: false, code: String(x.code), message: String(x.message) }
  }
  const rec = (r ?? {}) as { id?: unknown; dispatch_id?: unknown; claim_id?: unknown; room_id?: unknown }
  const id = rec.id ?? rec.dispatch_id ?? rec.claim_id
  const roomId = typeof rec.room_id === 'string' ? rec.room_id : undefined
  return { ok: true, ...(typeof id === 'string' ? { id } : {}), ...(roomId === undefined ? {} : { roomId }) }
}

export class OrkestEvidenceRemote extends TypertRemoteService {
  constructor(ctx: Context) {
    super(ctx, 'orkestEvidenceRemote', { namespace: 'orkestEvidence' })
  }

  private svc(): OrkestEvidence | undefined {
    return (this.ctx as unknown as { get(name: string): unknown }).get(EVIDENCE_SERVICE) as OrkestEvidence | undefined
  }

  private async act(run: (svc: OrkestEvidence) => Promise<unknown>): Promise<EvidenceActionResult | EvidenceNotReady> {
    const svc = this.svc()
    return svc === undefined ? NOT_READY : ack(await run(svc))
  }

  /** 验收视图（主张树、三卡、Finding、当前验收结论、上次查看后的变化）。 */
  @Remote('view')
  async view(input: TaskInput): Promise<AcceptanceView | EvidenceActionResult | EvidenceNotReady> {
    const svc = this.svc()
    if (svc === undefined) return NOT_READY
    const v = await svc.view(input)
    return 'claims' in v ? v : ack(v)
  }

  @Remote('createClaim') async createClaim(input: CreateClaimInput): Promise<EvidenceActionResult | EvidenceNotReady> { return this.act(s => s.createClaim(input)) }
  @Remote('modifyClaim') async modifyClaim(input: ModifyClaimInput): Promise<EvidenceActionResult | EvidenceNotReady> { return this.act(s => s.modifyClaim(input)) }
  @Remote('withdrawClaim') async withdrawClaim(input: ReasonedChangeInput): Promise<EvidenceActionResult | EvidenceNotReady> { return this.act(s => s.withdrawClaim(input)) }
  @Remote('markNotApplicable') async markNotApplicable(input: ReasonedChangeInput): Promise<EvidenceActionResult | EvidenceNotReady> { return this.act(s => s.markNotApplicable(input)) }
  @Remote('approveProposal') async approveProposal(input: DecideProposalInput): Promise<EvidenceActionResult | EvidenceNotReady> { return this.act(s => s.approveProposal(input)) }
  @Remote('rejectProposal') async rejectProposal(input: DecideProposalInput): Promise<EvidenceActionResult | EvidenceNotReady> { return this.act(s => s.rejectProposal(input)) }
  @Remote('addNote') async addNote(input: NoteInput): Promise<EvidenceActionResult | EvidenceNotReady> { return this.act(s => s.addNote(input)) }
  @Remote('attachDispatch') async attachDispatch(input: AttachDispatchInput): Promise<EvidenceActionResult | EvidenceNotReady> { return this.act(s => s.attachDispatch(input)) }
  @Remote('startReview') async startReview(input: StartReviewInput): Promise<EvidenceActionResult | EvidenceNotReady> { return this.act(s => s.startReview(input)) }
  @Remote('designVerification') async designVerification(input: DesignVerificationInput): Promise<EvidenceActionResult | EvidenceNotReady> { return this.act(s => s.designVerification(input)) }
  @Remote('sendFindings') async sendFindings(input: SendFindingsInput): Promise<EvidenceActionResult | EvidenceNotReady> { return this.act(s => s.sendFindings(input)) }
  @Remote('resolveFinding') async resolveFinding(input: FindingResolveInput): Promise<EvidenceActionResult | EvidenceNotReady> { return this.act(s => s.resolveFinding(input)) }
  @Remote('dismissFinding') async dismissFinding(input: FindingDismissInput): Promise<EvidenceActionResult | EvidenceNotReady> { return this.act(s => s.dismissFinding(input)) }
  @Remote('reopenFinding') async reopenFinding(input: FindingReopenInput): Promise<EvidenceActionResult | EvidenceNotReady> { return this.act(s => s.reopenFinding(input)) }
  @Remote('decideAcceptance') async decideAcceptance(input: DecideAcceptanceInput): Promise<EvidenceActionResult | EvidenceNotReady> { return this.act(s => s.decideAcceptance(input)) }
  @Remote('markSeen') async markSeen(input: TaskInput): Promise<EvidenceActionResult | EvidenceNotReady> { return this.act(async s => { await s.markSeen(input); return {} }) }
}
