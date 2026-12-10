/**
 * F016 T021 — `orkest/evidence-declared` 的处理与启动对账（spec `FR-002` / `FR-011`；design §5「`evidence` 的处理（插件）」）。
 *
 * 按 `call_seq` 依次处理一次执行收下的 evidence（与建议的 verdict 无关）：
 * 1. findings → 锚点解析后落 Finding；2. finding_updates → 按规则受理或降为附注；
 * 3. claim_results → 主张须属于本任务；在所给 `rev` 下写证据链接（`ref = dispatch:<本派工>`，`stance` 由结果定，非检视行为派工标
 *    `self_report`），`argument` 落论证，`refs` 里可解析的另各写一条（`from_dispatch_id` 都是本派工：引用别的派工只是上下文，
 *    不是那个派工的结论，见 `conclusionDispatchOf`）；rev 超前 / 主张不在本任务 → 跳过并记日志；
 * 4. claim_proposals → 变更请求（同一主张的旧 pending 请求 superseded）。
 * 检视派工处理完后：未关闭的新 Finding 补附到以该检视为来源、仍 proposed 的推荐（fail 边，DOC-005）。
 * 各步按确定性键幂等，事件重复与启动对账（按 `listEvidenceDeclared` 全量重放）都不重复写。
 */
import type { CapabilityDispatchView, DeclaredEvidenceCall, EvidenceDeclaredEvent } from '@qiaozhi/orkest-contracts'

import { isSelfReportMode } from './claim-status.ts'
import { recordProposal } from './claims.ts'
import { applyFindingUpdates, recordMemberFindings } from './findings.ts'
import type { AnchorResolver, IntakeContext } from './findings.ts'
import { amendAfterReview } from './findings-send.ts'
import type { FindingsSendCore } from './findings-send.ts'
import { addArgument, attachEvidence } from './links.ts'
import { parseEvidenceRef } from './refs.ts'
import type { EvidenceRejection, EvidenceRuntime } from './runtime.ts'
import { isRejection } from './runtime.ts'

export interface IntakeCore extends Pick<FindingsSendCore, 'dispatchesOf' | 'amendProposed'> {
  dispatchView(dispatchId: string): Promise<CapabilityDispatchView | undefined | EvidenceRejection>
  declaredEvidenceOf(executionId: string): Promise<readonly DeclaredEvidenceCall[] | EvidenceRejection>
  listEvidenceDeclared(query: { readonly since?: string }): Promise<readonly EvidenceDeclaredEvent[] | EvidenceRejection>
}

/** 处理一次执行的 evidence；Core 读不到（未就绪等）时返回拒绝，由调用方稍后重试。 */
export async function processEvidenceDeclared(rt: EvidenceRuntime, core: IntakeCore, anchor: AnchorResolver, event: EvidenceDeclaredEvent): Promise<EvidenceRejection | undefined> {
  const view = await core.dispatchView(event.dispatch_id)
  if (isRejection(view)) return view
  if (view === undefined) { rt.log.warn(`evidence-declared：派工 ${event.dispatch_id} 不存在，跳过`); return undefined }
  const calls = await core.declaredEvidenceOf(event.execution_id)
  if (isRejection(calls)) return calls
  const findingIds: string[] = []
  for (const call of [...calls].sort((a, b) => a.call_seq - b.call_seq)) {
    const ctx: IntakeContext = { taskId: event.task_id, dispatch: view, executionId: event.execution_id, suggestionId: call.suggestion_id }
    const ev = call.evidence
    if (ev.findings !== undefined) findingIds.push(...(await recordMemberFindings(rt, anchor, ctx, ev.findings)).recorded.map(f => f.id))
    if (ev.finding_updates !== undefined) await applyFindingUpdates(rt, ctx, ev.finding_updates)
    for (const [index, r] of (ev.claim_results ?? []).entries()) await claimResult(rt, ctx, index, r)
    for (const [index, p] of (ev.claim_proposals ?? []).entries()) {
      const recorded = await recordProposal(rt, { taskId: ctx.taskId, kind: p.kind, ...(p.claim_id === undefined ? {} : { claimId: p.claim_id }), ...(p.text === undefined ? {} : { text: p.text }), reason: p.reason, index, fromDispatchId: view.dispatchId, fromSuggestionId: call.suggestion_id })
      if (isRejection(recorded)) rt.log.warn(`claim_proposals[${String(index)}]（${call.suggestion_id}）未登记：${recorded.message}`)
    }
  }
  if (view.mode === 'verify' && findingIds.length > 0) await amendAfterReview(rt, core, { taskId: event.task_id, reviewDispatchId: view.dispatchId, findingIds })
  return undefined
}

type ClaimResult = NonNullable<DeclaredEvidenceCall['evidence']['claim_results']>[number]

async function claimResult(rt: EvidenceRuntime, ctx: IntakeContext, index: number, r: ClaimResult): Promise<void> {
  const claim = rt.store.get('claims', r.claim_id)
  const where = `claim_results[${String(index)}]（${ctx.suggestionId}）`
  if (claim === undefined || claim.task_id !== ctx.taskId) { rt.log.warn(`${where}：主张 ${r.claim_id} 不属于本任务，未登记`); return }
  const base = {
    claimId: r.claim_id, rev: r.rev, stance: r.result === 'pass' ? 'supports' as const : 'refutes' as const, origin: 'claim_result' as const,
    fromDispatchId: ctx.dispatch.dispatchId, selfReport: isSelfReportMode(ctx.dispatch.mode),
  }
  const main = await attachEvidence(rt, { ...base, ref: `dispatch:${ctx.dispatch.dispatchId}`, key: [ctx.suggestionId, String(index)] })
  if (isRejection(main)) { rt.log.warn(`${where}：${main.message}`); return }
  if (r.argument !== undefined && r.argument.trim() !== '') await addArgument(rt, { claimId: r.claim_id, rev: r.rev, text: r.argument, author: `dispatch:${ctx.dispatch.dispatchId}`, key: [ctx.suggestionId, String(index)] })
  for (const ref of r.refs ?? []) {
    if (parseEvidenceRef(ref).kind === 'unknown') { rt.log.warn(`${where}：引用 ${ref} 解析不了，未登记`); continue }
    await attachEvidence(rt, { ...base, ref, key: [ctx.suggestionId, String(index), ref] })
  }
}

/**
 * 启动对账：按 Core 派生的清单全量重放（幂等）。清单读不到（Core 未就绪）时返回拒绝，由调用方重试。单个执行：
 * - 抛错（坏数据）只记 warn 跳过、继续后面的执行——不让一条坏数据挡住其余执行（F016-CODE-033），它留给下次启动或事件再补；
 * - 被拒（Core 暂时读不到，`processEvidenceDeclared` 的契约：由调用方稍后重试）也继续后面的执行，但最后返回首个拒绝，让 wiring 按
 *   2s × 90 次整轮重试（幂等），不吞成「等下次启动」（F016-CODE-063）。
 */
export async function reconcileEvidence(rt: EvidenceRuntime, core: IntakeCore, anchor: AnchorResolver): Promise<EvidenceRejection | undefined> {
  const events = await core.listEvidenceDeclared({})
  if (isRejection(events)) return events
  let first: EvidenceRejection | undefined
  for (const event of events) {
    try {
      const failed = await processEvidenceDeclared(rt, core, anchor, event)
      if (failed !== undefined) first ??= { ...failed, message: `evidence（${event.execution_id}）未处理完：${failed.message}` }
    } catch (error) {
      rt.log.warn(`启动对账：evidence（${event.execution_id}）处理失败：${error instanceof Error ? error.message : String(error)}；下次启动再补`)
    }
  }
  return first
}
