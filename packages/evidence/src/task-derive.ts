/**
 * F016 — 一个任务的主张树派生（spec `FR-003`；NFR-001：一次派生对各表只读一次）。验收结论与验收视图共用。
 */
import type { CapabilityDispatchView } from '@qiaozhi/orkest-contracts'

import { deriveClaimStatus } from './claim-status.ts'
import type { DerivedClaimStatus, DispatchFacts } from './claim-status.ts'
import { foldFinding, isClosed } from './finding-state.ts'
import type { FoldedFinding } from './finding-state.ts'
import type { EvidenceRuntime } from './runtime.ts'
import type { ClaimRecord, ClaimRevisionRecord, CommandCheckRecord, EvidenceLinkRecord, FindingEventRecord, FindingRecord } from './schema.ts'

/** Core 派工视图 → 派生用的事实。 */
export function factsOfView(v: CapabilityDispatchView): DispatchFacts {
  return {
    ...(v.mode === undefined ? {} : { mode: v.mode }), ...(v.coldStart === undefined ? {} : { coldStart: v.coldStart }),
    ...(v.reviewerIsolated === undefined ? {} : { reviewerIsolated: v.reviewerIsolated }),
    ...(v.reviewContextExpanded === undefined ? {} : { reviewContextExpanded: v.reviewContextExpanded }),
    ...(v.independence === undefined ? {} : { independence: v.independence.verdict }), ...(v.settledAt === undefined ? {} : { settledAt: v.settledAt }),
  }
}

export interface DerivedClaim {
  readonly claim: ClaimRecord
  readonly revision: ClaimRevisionRecord
  readonly links: readonly EvidenceLinkRecord[]
  readonly derived: DerivedClaimStatus
}

export interface DerivedTask {
  readonly claims: readonly DerivedClaim[]
  readonly findings: readonly (FindingRecord & { readonly folded: FoldedFinding })[]
  /** 本次派生读到的表（调用方接着用，不再重读——NFR-001）：本任务主张的全部 revision、各 Finding 的事件（按 at 排序）、命令证据（按执行）。 */
  readonly read: {
    readonly revisions: readonly ClaimRevisionRecord[]
    readonly findingEvents: ReadonlyMap<string, readonly FindingEventRecord[]>
    readonly checks: ReadonlyMap<string, CommandCheckRecord>
  }
}

function groupBy<T>(items: readonly T[], key: (item: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>()
  for (const item of items) {
    const k = key(item)
    const list = out.get(k)
    if (list === undefined) out.set(k, [item])
    else list.push(item)
  }
  return out
}

/** 派生某任务的全部主张（撤回的也在内，状态 withdrawn）与 Finding 状态。各表只读一次。 */
export function deriveTask(rt: Pick<EvidenceRuntime, 'store'>, taskId: string, views: readonly CapabilityDispatchView[]): DerivedTask {
  const claims = rt.store.list('claims').filter(c => c.task_id === taskId).sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
  const ids = new Set(claims.map(c => c.id))
  const taskRevisions = rt.store.list('claim_revisions').filter(r => ids.has(r.claim_id))
  const revisions = new Map(taskRevisions.map(r => [`${r.claim_id}@${String(r.rev)}`, r]))
  const links = groupBy(rt.store.list('evidence_links').filter(l => ids.has(l.claim_id)), l => l.claim_id)
  const events = groupBy(rt.store.list('finding_events'), e => e.finding_id)
  const findings = rt.store.list('findings').filter(f => f.task_id === taskId).map(f => ({ ...f, folded: foldFinding(events.get(f.id) ?? []) }))
  const facts = new Map(views.map(v => [v.dispatchId, factsOfView(v)]))
  // 命令证据按任务限定：只读本任务派工的核对记录（F016-CODE-070）。
  const checks = new Map(rt.store.list('command_checks').filter(c => facts.has(c.dispatch_id)).map(c => [c.execution_id, c]))
  const out: DerivedClaim[] = []
  for (const claim of claims) {
    const revision = revisions.get(`${claim.id}@${String(claim.current_rev)}`)
    if (revision === undefined) continue // 指针指向未落盘的 revision：启动前推修好之前不呈现
    const mine = links.get(claim.id) ?? []
    const derived = deriveClaimStatus({
      state: claim.state, currentRev: claim.current_rev, currentKind: revision.kind, links: mine,
      findings: findings.filter(f => f.claim_id === claim.id).map(f => ({ severity: f.severity, open: !isClosed(f.folded.state) })),
      dispatch: id => facts.get(id), check: id => checks.get(id),
    })
    out.push({ claim, revision, links: mine, derived })
  }
  const findingEvents = new Map([...events].map(([id, list]) => [id, [...list].sort((a, b) => a.at.localeCompare(b.at))]))
  return { claims: out, findings, read: { revisions: taskRevisions, findingEvents, checks } }
}
