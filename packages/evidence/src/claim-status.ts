/**
 * F016 T020 — 主张状态派生（spec `FR-003` / §5；design §5「主张状态派生」与验收含义表）。纯函数，不落盘（只在验收记录里冻结）。
 *
 * 只看挂在主张**当前基线 revision** 下的证据：
 * - ⚠ failed：有未关闭的阻断级关联 Finding，或最近一次检视结论 / 最近一次执行核对不通过；
 * - ⚠ unsupported：当前 revision 下没有任何证据（旧 revision 下有证据时是 ◐「基线已变」）；
 * - ✓ verified：最近一次检视结论通过且该检视可支撑 ✓、没有未关闭的关联 Finding、关联的执行核对全部通过；
 * - ◐ pending：其余（实现方自述、附注、degraded、无独立性记录、执行证据不完整 / 未知 / 查不到记录）。
 *
 * 检视的验收含义（DOC-015 / DOC-014）：`independent` / `correlated` → 可支撑（结论行同为「独立检视通过」）；无独立性、`verify`、
 * 冷启动（对象只有文件）→ 可支撑（「独立检视通过（对象为文件）」）；`degraded` → 「待独立验证」；无 `mode` 的历史派工或非冷启动 →
 * 「无独立性记录」（不回填，#7）。结论行只写验收含义，**不出现独立性档位字样**——档位与依据只在 Core 的「这次给了它什么」。
 */
import { parseEvidenceRef } from './refs.ts'
import type { ClaimRecord, ClaimRevisionRecord, CommandCheckRecord, EvidenceLinkRecord, FindingRecord } from './schema.ts'

/** 派生用的派工事实（取自 Core 的 CapabilityDispatchView）。 */
export interface DispatchFacts {
  readonly mode?: string
  readonly coldStart?: boolean
  /** F062：纯净的开发轨专职检视会话（第 2+ 轮续接检视自身会话、未扩大覆盖），用于纯文件检视支撑 ✓。 */
  readonly reviewerIsolated?: boolean
  readonly reviewContextExpanded?: boolean
  readonly independence?: 'independent' | 'correlated' | 'degraded'
  readonly settledAt?: string
}

export interface ClaimStatusInput {
  readonly state: ClaimRecord['state']
  readonly currentRev: number
  readonly currentKind: ClaimRevisionRecord['kind']
  /** 该主张的全部证据链接（各 revision）。 */
  readonly links: readonly EvidenceLinkRecord[]
  /** 关联到该主张的 Finding（`open` = 未 resolved / dismissed）。 */
  readonly findings: readonly { readonly severity: FindingRecord['severity']; readonly open: boolean }[]
  readonly dispatch: (dispatchId: string) => DispatchFacts | undefined
  readonly check: (executionId: string) => Pick<CommandCheckRecord, 'verdict' | 'checked_at'> | undefined
}

export type ClaimStatus = 'verified' | 'pending' | 'unsupported' | 'failed' | 'not_applicable' | 'withdrawn'
export type ConclusionReason =
  | 'independent_pass' | 'independent_pass_files' | 'awaiting_independent' | 'no_independence_record' | 'evidence_incomplete' | 'baseline_changed'
  | 'verification_failed' | 'no_evidence'

export interface DerivedClaimStatus {
  readonly status: ClaimStatus
  readonly reason?: ConclusionReason
  /** 展开时给用户看的证据所在 revision（基线已变时是最近有证据的旧 revision）。 */
  readonly evidenceRev: number
  /** 当前 revision 下的证据链接。 */
  readonly current: readonly EvidenceLinkRecord[]
}

/** 结论行文案（验收含义层面）。 */
export const CONCLUSION_TEXT = {
  independent_pass: '独立检视通过',
  independent_pass_files: '独立检视通过（对象为文件）',
  awaiting_independent: '待独立验证',
  no_independence_record: '无独立性记录',
  evidence_incomplete: '证据不完整',
  baseline_changed: (from: number, to: number) => `基线已变：下面的证据验的是 r${String(from)}，r${String(to)} 的证据尚未产生`,
  verification_failed: '验证失败',
  no_evidence: '没有证据——这条主张目前只是一句话',
} as const satisfies Record<ConclusionReason, string | ((from: number, to: number) => string)>

/** 检视派工：`verify`，或没有 `mode` 的历史派工（可能是检视，只到 ◐）。 */
const isReview = (f: DispatchFacts): boolean => f.mode === undefined || f.mode === 'verify'

/**
 * 该行为的派工回报的主张结果记为自述（F016-CODE-022）：已定义行为且不是检视（实现、返工、研究、讨论、执行……）。
 * 无行为记录的历史派工不标（派生时按「无独立性记录」只到 ◐，#7 不回填）。
 */
export const isSelfReportMode = (mode: string | undefined): boolean => mode !== undefined && mode !== 'verify'

/**
 * 链接若是它所引派工**自己**的结论，返回该派工 id（F016-CODE-002）：`dispatch:<V>` 且 `from_dispatch_id === V`——V 的成员按冻结指令
 * 回报的主张结果，或用户把 V 的结论附上（`from_dispatch_id` 同为 V）。别的派工在 `refs` 里引用 `dispatch:<V>` 只是上下文：立场是引用方的，
 * 不能当成 V 的结论；实现方自述也不是检视结论。派生、覆盖与视图同口径。
 */
export function conclusionDispatchOf(link: Pick<EvidenceLinkRecord, 'ref' | 'self_report' | 'from_dispatch_id'>): string | undefined {
  const ref = parseEvidenceRef(link.ref)
  if (ref.kind !== 'dispatch' || link.self_report || link.from_dispatch_id !== ref.dispatchId) return undefined
  return ref.dispatchId
}

/** 检视通过的验收含义。 */
function supportOf(f: DispatchFacts): ConclusionReason {
  if (f.mode === undefined) return 'no_independence_record'
  if (f.reviewContextExpanded === true || f.independence === 'degraded') return 'awaiting_independent'
  if (f.independence === 'independent' || f.independence === 'correlated') return 'independent_pass'
  return f.coldStart === true || f.reviewerIsolated === true ? 'independent_pass_files' : 'no_independence_record'
}

export function deriveClaimStatus(input: ClaimStatusInput): DerivedClaimStatus {
  const current = input.links.filter(l => l.claim_rev === input.currentRev)
  const base = { evidenceRev: input.currentRev, current }
  if (input.state === 'withdrawn' || input.currentKind === 'withdraw') return { status: 'withdrawn', ...base }
  if (input.currentKind === 'not_applicable') return { status: 'not_applicable', ...base }

  // 最近一次检视结论（只认检视者自己的结论链接；实现方自述、别的派工对它的引用都不算）与执行核对。
  let review: { link: EvidenceLinkRecord; facts: DispatchFacts; at: string } | undefined
  const checks: Pick<CommandCheckRecord, 'verdict' | 'checked_at'>[] = []
  // 查不到记录的 check 链接（核对写到一半）按证据不完整，不静默忽略（F016-CODE-011）。
  let checkMissing = false
  // 检视对该主张有自己的结论（claim_result）时，用户附上的同一检视结论不再参与（F016-CODE-056：附加不能盖过检视者的驳回）。
  const ownResult = new Set(current.filter(l => l.origin === 'claim_result').map(conclusionDispatchOf).filter(id => id !== undefined))
  for (const link of current) {
    const ref = parseEvidenceRef(link.ref)
    const reviewed = conclusionDispatchOf(link)
    if (reviewed !== undefined) {
      if (link.origin === 'user' && ownResult.has(reviewed)) continue
      const facts = input.dispatch(reviewed)
      // 没有结算时刻的检视结论未定，不以链接时刻兜底（F016-CODE-003）。
      if (facts === undefined || !isReview(facts) || facts.settledAt === undefined) continue
      const at = facts.settledAt
      // 先后：结算时刻 → 链接时刻；仍并列（同一检视同一毫秒落的多条）时驳回优先，与存储顺序无关（F016-CODE-012，#33 取保守）。
      const later = review === undefined || at > review.at || (at === review.at && (link.created_at > review.link.created_at
        || (link.created_at === review.link.created_at && link.stance === 'refutes' && review.link.stance !== 'refutes')))
      if (later) review = { link, facts, at }
    } else if (ref.kind === 'check' && link.origin === 'execute_check') {
      // 只认执行核对自己写下的 check 链接（只挂在清单点名的本任务主张上）；成员在 refs 里写的 `check:` 只是上下文（F016-CODE-070）。
      const c = input.check(ref.executionId)
      if (c === undefined) checkMissing = true
      else checks.push(c)
    }
  }
  const latestCheck = checks.sort((a, b) => a.checked_at.localeCompare(b.checked_at)).at(-1)
  const openFindings = input.findings.filter(f => f.open)
  if (openFindings.some(f => f.severity === 'blocking') || review?.link.stance === 'refutes' || latestCheck?.verdict === 'fail') {
    return { status: 'failed', reason: 'verification_failed', ...base }
  }
  if (current.length === 0) {
    const older = input.links.filter(l => l.claim_rev < input.currentRev).reduce((max, l) => Math.max(max, l.claim_rev), 0)
    return older > 0
      ? { status: 'pending', reason: 'baseline_changed', evidenceRev: older, current }
      : { status: 'unsupported', reason: 'no_evidence', ...base }
  }
  if (review !== undefined) {
    const support = supportOf(review.facts)
    if (support === 'independent_pass' || support === 'independent_pass_files') {
      if (checkMissing || checks.some(c => c.verdict !== 'pass')) return { status: 'pending', reason: 'evidence_incomplete', ...base }
      if (openFindings.length > 0) return { status: 'pending', reason: 'awaiting_independent', ...base }
      return { status: 'verified', reason: support, ...base }
    }
    return { status: 'pending', reason: support, ...base }
  }
  if (checkMissing || checks.some(c => c.verdict === 'incomplete' || c.verdict === 'unknown')) return { status: 'pending', reason: 'evidence_incomplete', ...base }
  return { status: 'pending', reason: 'awaiting_independent', ...base }
}

/** 三张卡：已独立验证 / 有证据待验证 / 需要你处理（和 = 非不适用、未撤回的主张数），另计不适用。 */
export function cardsOf(statuses: readonly Pick<DerivedClaimStatus, 'status'>[]): { verified: number; pending: number; attention: number; notApplicable: number } {
  const cards = { verified: 0, pending: 0, attention: 0, notApplicable: 0 }
  for (const { status } of statuses) {
    if (status === 'verified') cards.verified++
    else if (status === 'pending') cards.pending++
    else if (status === 'unsupported' || status === 'failed') cards.attention++
    else if (status === 'not_applicable') cards.notApplicable++
  }
  return cards
}
