/**
 * F016 T029 — 验收视图里需要 Core 参与的用户动作（design §4「成员拿到标识的来源」、§6 树顶动作）。
 *
 * - 发起检视 / 为主张设计验证：指令逐条冻结所选主张 `<claim_id>@<rev> 主张文本`（成员只能照抄出现过的标识，DOC-002），
 *   经 Core `proposeForCapability` 出推荐卡，由用户确认；Finding 摘要与指令分开（`findingBrief`）。
 * - 手动附检视结论（「开发」组合沿出边自动来的检视不带主张，结论不自动挂主张）：派工须属本任务；检视须已结算且有结论，立场取结论
 *   （不能把运行中或不通过的检视附为支持，#33）——检视对该主张已有自己的 claim_result 时以它为准（F016-CODE-056）；在主张文本
 *   最近一次改变（r ≥ 2）之前结算、或自己回报的是旧 revision 的检视不能附（F016-CODE-057 / 078）；非检视行为派工记为自述。
 * - 上次查看：每个（任务, 查看者）一个时刻，只影响变更行的高亮。
 */
import type { CapabilityDispatchView } from '@qiaozhi/orkest-contracts'

import { conclusionDispatchOf, isSelfReportMode } from './claim-status.ts'
import { revisionsOf } from './claims.ts'
import { isClosed } from './finding-state.ts'
import { renderFindingBrief } from './findings-send.ts'
import { findingsOf } from './findings.ts'
import { attachEvidence } from './links.ts'
import type { EvidenceRejection, EvidenceRuntime } from './runtime.ts'
import { isRejection, rejectWith } from './runtime.ts'
import { STANCES } from './schema.ts'
import type { ClaimRevisionRecord, EvidenceLinkRecord } from './schema.ts'

export interface UserActionsCore {
  dispatchesOf(taskId: string): Promise<readonly CapabilityDispatchView[] | EvidenceRejection>
  proposeForCapability(input: {
    readonly requestId: string; readonly roomId: string; readonly behavior: 'verify' | 'implement'; readonly instruction: string
    readonly comboRef?: string; readonly subjectDispatchId?: string; readonly findingBrief?: { readonly ids: readonly string[]; readonly text: string }
    readonly startCombo?: { readonly comboId: 'verify' }
  }): Promise<{ readonly dispatch_id: string } | EvidenceRejection>
}

/** 冻结所选主张（按给定顺序），每条 `<claim_id>@<rev> 主张文本`。 */
function frozenClaims(rt: EvidenceRuntime, taskId: string, claimIds: readonly string[]): string | EvidenceRejection {
  if (claimIds.length === 0) return rejectWith('no_claims', '先选主张')
  const lines: string[] = []
  for (const id of claimIds) {
    const c = rt.store.get('claims', id)
    if (c === undefined || c.task_id !== taskId) return rejectWith('claim_not_in_task', `主张 ${id} 不属于本任务`)
    const rev = rt.store.list('claim_revisions').find(r => r.claim_id === id && r.rev === c.current_rev)
    lines.push(`${id}@${String(c.current_rev)} ${rev?.text ?? ''}`)
  }
  return lines.join('\n')
}

/** 浏览器入参的运行期形状校验（Remote 只有类型声明，缺字段时不得抛 TypeError，F016-CODE-032）。 */
const isText = (v: unknown): v is string => typeof v === 'string' && v.trim() !== ''
const isTextList = (v: unknown): v is readonly string[] => Array.isArray(v) && v.every(isText)

function proposeShapeError(input: { readonly taskId: unknown; readonly requestId: unknown; readonly claimIds: unknown; readonly comboRef?: unknown }): EvidenceRejection | undefined {
  if (!isText(input.taskId) || !isText(input.requestId)) return rejectWith('invalid_input', 'taskId 与 requestId 必填')
  if (!isTextList(input.claimIds)) return rejectWith('invalid_input', 'claimIds 须是主张 id 列表')
  if (input.comboRef !== undefined && !isText(input.comboRef)) return rejectWith('invalid_input', 'comboRef 须是执行组合引用')
  return undefined
}

async function roomOf(core: UserActionsCore, taskId: string): Promise<string | EvidenceRejection> {
  const views = await core.dispatchesOf(taskId)
  if (isRejection(views)) return views
  return views[0]?.roomId ?? rejectWith('no_room', '任务还没有派工，找不到会话')
}

export interface StartReviewInput {
  readonly taskId: string
  readonly claimIds: readonly string[]
  readonly requestId: string
  /** 待复检的 Finding（随派工下发，检视成员按 id 回 resolved）。 */
  readonly findingIds?: readonly string[]
  readonly subjectDispatchId?: string
  readonly comboRef?: string
}

export async function startReview(rt: EvidenceRuntime, core: UserActionsCore, input: StartReviewInput): Promise<{ readonly dispatch_id: string } | EvidenceRejection> {
  const shape = proposeShapeError(input)
    ?? (input.findingIds !== undefined && !isTextList(input.findingIds) ? rejectWith('invalid_input', 'findingIds 须是 Finding id 列表') : undefined)
    ?? (input.subjectDispatchId !== undefined && !isText(input.subjectDispatchId) ? rejectWith('invalid_input', 'subjectDispatchId 须是派工 id') : undefined)
  if (shape !== undefined) return shape
  const claims = frozenClaims(rt, input.taskId, input.claimIds)
  if (typeof claims !== 'string') return claims
  // 任务内校验（F016-CODE-032）：对象派工与待复检 Finding 都须属本任务，不静默丢、不把别的任务的派工当对象。
  const views = await core.dispatchesOf(input.taskId)
  if (isRejection(views)) return views
  const roomId = views[0]?.roomId
  if (roomId === undefined) return rejectWith('no_room', '任务还没有派工，找不到会话')
  if (input.subjectDispatchId !== undefined && !views.some(v => v.dispatchId === input.subjectDispatchId)) return rejectWith('dispatch_not_in_task', `派工 ${input.subjectDispatchId} 不属于本任务`)
  const inTask = findingsOf(rt, input.taskId)
  const stray = (input.findingIds ?? []).find(id => !inTask.some(f => f.id === id))
  if (stray !== undefined) return rejectWith('finding_not_in_task', `Finding ${stray} 不属于本任务`)
  const chosen = inTask.filter(f => input.findingIds?.includes(f.id) === true)
  // 待复检只收已交给实现成员的（sent / acknowledged，F016-CODE-031）：草稿还没人修，复检没有对象；已关闭的要先重新打开。
  const draft = chosen.find(f => f.folded.state === 'draft')
  if (draft !== undefined) return rejectWith('finding_not_sent', `Finding ${draft.id} 还是草稿：先交给实现成员，再复检`)
  const closed = chosen.find(f => isClosed(f.folded.state))
  if (closed !== undefined) return rejectWith('finding_closed', `Finding ${closed.id} 已关闭：先重新打开，再复检`)
  return core.proposeForCapability({
    requestId: input.requestId, roomId, behavior: 'verify',
    instruction: `检视下列主张是否成立，逐条用 handoff 的 evidence.claim_results 回报（claim_id、rev、pass / fail 与依据）：\n${claims}`,
    ...(input.comboRef === undefined ? {} : { comboRef: input.comboRef }), ...(input.subjectDispatchId === undefined ? {} : { subjectDispatchId: input.subjectDispatchId }),
    ...(chosen.length === 0 ? {} : { findingBrief: renderFindingBrief(chosen) }),
  })
}

export interface DesignVerificationInput {
  readonly taskId: string
  readonly claimIds: readonly string[]
  readonly requestId: string
  readonly comboRef?: string
}

export async function designVerification(rt: EvidenceRuntime, core: UserActionsCore, input: DesignVerificationInput): Promise<{ readonly dispatch_id: string } | EvidenceRejection> {
  const shape = proposeShapeError(input)
  if (shape !== undefined) return shape
  const claims = frozenClaims(rt, input.taskId, input.claimIds)
  if (typeof claims !== 'string') return claims
  const roomId = await roomOf(core, input.taskId)
  if (typeof roomId !== 'string') return roomId
  return core.proposeForCapability({
    requestId: input.requestId, roomId, behavior: 'implement', startCombo: { comboId: 'verify' },
    instruction: `为下列主张设计验证：写清每条怎么验，并在 handoff 的 evidence.commands 里给出要运行的命令（每条用 claim_ids 写明验哪条主张）：\n${claims}`,
    ...(input.comboRef === undefined ? {} : { comboRef: input.comboRef }),
  })
}

export interface AttachDispatchInput {
  readonly taskId: string
  readonly claimId: string
  readonly dispatchId: string
  readonly stance: EvidenceLinkRecord['stance']
  readonly requestId: string
}

export async function attachDispatchEvidence(rt: EvidenceRuntime, core: Pick<UserActionsCore, 'dispatchesOf'>, input: AttachDispatchInput): Promise<EvidenceLinkRecord | EvidenceRejection> {
  // 形状（F016-CODE-062）：自述路径的立场用户自选，不校验就会带着缺失 / 越界的 stance 落到 store 的 schema 校验上抛错。
  if (!isText(input.taskId) || !isText(input.claimId) || !isText(input.dispatchId) || !isText(input.requestId)) return rejectWith('invalid_input', 'taskId、claimId、dispatchId 与 requestId 必填')
  if (!(STANCES as readonly unknown[]).includes(input.stance)) return rejectWith('invalid_input', 'stance 须是 supports 或 refutes')
  const views = await core.dispatchesOf(input.taskId)
  if (isRejection(views)) return views
  const v = views.find(x => x.dispatchId === input.dispatchId)
  if (v === undefined) return rejectWith('dispatch_not_in_task', `派工 ${input.dispatchId} 不属于本任务`)
  const claim = rt.store.get('claims', input.claimId)
  if (claim === undefined || claim.task_id !== input.taskId) return rejectWith('claim_not_in_task', `主张 ${input.claimId} 不属于本任务`)
  if (!isSelfReportMode(v.mode)) {
    // 检视结论（F016-CODE-003）：只收已结算、有结论的检视，立场取结论（通过 → 支持、不通过 → 反驳），用户不能自选。
    if (v.state !== 'settled' || v.settledAt === undefined) return rejectWith('review_not_settled', `检视 ${input.dispatchId} 还没有结算，结论未定`)
    const verdict = v.verifyVerdict === 'pass' ? 'supports' : v.verifyVerdict === 'fail' ? 'refutes' : undefined
    if (verdict === undefined) return rejectWith('review_no_verdict', `派工 ${input.dispatchId} 没有可核对的检视结论（${v.verifyVerdict ?? '无行为记录'}）`)
    const own = ownResultsOf(rt, input.claimId, input.dispatchId)
    // 它自己回报的是旧 revision：验的是那一版，不能支撑当前 revision（F016-CODE-057，#33）。
    const stale = own.find(l => l.claim_rev !== claim.current_rev)
    if (stale !== undefined) {
      return rejectWith('review_predates_revision', `检视 ${input.dispatchId} 回报的是该主张 r${String(stale.claim_rev)} 的结论，不能附到当前 r${String(claim.current_rev)}`)
    }
    // 主张文本最近一次改变之后才结算的检视才可能见过当前文本（F016-CODE-057 / 078，#33）。第 1 版不算「改变」：
    // 「开发」组合自动派的检视本来就没带主张，早于主张创建结算也可由用户判断后附上（US-002 验收 6）。
    const changed = lastTextChangeOf(rt, claim.id, claim.current_rev)
    if (changed !== undefined && v.settledAt < changed.approved_at) {
      return rejectWith('review_predates_revision', `检视 ${input.dispatchId} 在主张文本改为 r${String(changed.rev)} 之前就已结算，没有验过当前文本，不能附到当前 revision`)
    }
    // 检视对这条主张已有自己的结论（claim_result）时以它为准，不取派工级整体结论（F016-CODE-056，#33）。
    const stance = own.find(l => l.stance === 'refutes')?.stance ?? own[0]?.stance ?? verdict
    if (input.stance !== stance) {
      const whose = own.length > 0 ? '该检视对这条主张的结论' : '该检视的结论'
      return rejectWith('stance_mismatch', `${whose}是「${stance === 'supports' ? '通过' : '不通过'}」，只能附为${stance === 'supports' ? '支持' : '反驳'}`)
    }
  }
  // 链接落在校验过的 revision 上（校验与写入之间主张被改时不顺延到新 revision）。
  return attachEvidence(rt, {
    claimId: input.claimId, rev: claim.current_rev, stance: input.stance, ref: `dispatch:${input.dispatchId}`, origin: 'user', fromDispatchId: input.dispatchId,
    selfReport: isSelfReportMode(v.mode), key: [input.requestId],
  })
}

/**
 * 截至 `upTo` 文本最近一次改变的 revision（r ≥ 2 且文本与前一版不同）；第 1 版（创建）与不改文本的 revision
 * （标为不适用、撤回、按原文改回）都不算。没有这样的 revision 返回 undefined。
 */
function lastTextChangeOf(rt: EvidenceRuntime, claimId: string, upTo: number): ClaimRevisionRecord | undefined {
  const revs = revisionsOf(rt, claimId).filter(r => r.rev <= upTo)
  for (let i = revs.length - 1; i > 0; i--) {
    const cur = revs[i] as ClaimRevisionRecord
    if (cur.text !== (revs[i - 1] as ClaimRevisionRecord).text) return cur
  }
  return undefined
}

/** 检视成员自己对该主张回报的结论链接（`claim_result`，各 revision）。 */
function ownResultsOf(rt: EvidenceRuntime, claimId: string, dispatchId: string): EvidenceLinkRecord[] {
  return rt.store.list('evidence_links').filter(l => l.claim_id === claimId && l.origin === 'claim_result' && conclusionDispatchOf(l) === dispatchId)
}

export function markSeen(rt: EvidenceRuntime, input: { readonly taskId: string; readonly viewer: string }): Promise<void> {
  return rt.queue.run(async () => { await rt.store.put('seen_marks', { task_id: input.taskId, viewer: input.viewer, seen_at: rt.now() }) })
}
