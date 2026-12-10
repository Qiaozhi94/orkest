/**
 * F016 T019 — 主张与验收基线（spec `FR-001` / §8 Q-001；design §3 `claims` / `claim_revisions` / `claim_proposals`）。
 *
 * - 主张文本是带 revision 的验收基线：revision 不可变、只前进。用户新建 / 改写 / 撤回 / 标为不适用各自直接生成新 revision；
 *   成员经 `handoff.evidence.claim_proposals` 提议的形成「基线变更请求」，用户批准前不生效。
 * - 写入顺序（存储无事务）：**先写 revision，后推 `claims.current_rev`**，最后记请求的决定；崩在中间由 {@link forwardClaimPointers}
 *   在启动时前推（缺 claims 记录的新建主张按 revision 上的 `task_id` 补建）。
 * - 全部写入经插件串行队列；确定性 id：用户新建取（任务, 请求 id），成员请求取（建议, 序号），批准新建取请求 id（#8 同取向）。
 */
import type { EvidenceRejection, EvidenceRuntime } from './runtime.ts'
import { rejectWith } from './runtime.ts'
import { claimRevisionKeyOf, evidenceIdOf } from './schema.ts'
import type { ClaimProposalRecord, ClaimRecord, ClaimRevisionRecord } from './schema.ts'

type ChangeKind = ClaimRevisionRecord['kind']

/** 某任务的主张（按 order）。 */
export function claimsOf(rt: Pick<EvidenceRuntime, 'store'>, taskId: string): ClaimRecord[] {
  return rt.store.list('claims').filter(c => c.task_id === taskId).sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
}

/** 某主张的全部 revision（按 rev 升序）。 */
export function revisionsOf(rt: Pick<EvidenceRuntime, 'store'>, claimId: string): ClaimRevisionRecord[] {
  return rt.store.list('claim_revisions').filter(r => r.claim_id === claimId).sort((a, b) => a.rev - b.rev)
}

const stateAfter = (kind: ChangeKind): ClaimRecord['state'] => (kind === 'withdraw' ? 'withdrawn' : 'active')

/** 推指针：claims 记录指向该 revision（缺记录时按 revision 补建）。 */
async function pointTo(rt: EvidenceRuntime, rev: ClaimRevisionRecord): Promise<ClaimRecord> {
  const existing = rt.store.get('claims', rev.claim_id)
  const claim: ClaimRecord = existing === undefined
    ? { id: rev.claim_id, task_id: rev.task_id, order: claimsOf(rt, rev.task_id).length, current_rev: rev.rev, state: stateAfter(rev.kind), created_at: rev.approved_at }
    : { ...existing, current_rev: rev.rev, state: stateAfter(rev.kind) }
  await rt.store.put('claims', claim)
  return claim
}

/** 写一条新 revision 并推指针（调用方已在队列内、已校验）。 */
async function appendRevision(rt: EvidenceRuntime, fields: Omit<ClaimRevisionRecord, 'rev' | 'approved_at'>): Promise<ClaimRevisionRecord> {
  const latest = revisionsOf(rt, fields.claim_id).at(-1)
  const rev: ClaimRevisionRecord = { ...fields, rev: (latest?.rev ?? 0) + 1, approved_at: rt.now() }
  await rt.store.put('claim_revisions', rev)
  await pointTo(rt, rev)
  return rev
}

/** 当前 revision（指针可能落后于已写的 revision：以已写的最新一条为准）。 */
const latestRevision = (rt: EvidenceRuntime, claimId: string): ClaimRevisionRecord | undefined => revisionsOf(rt, claimId).at(-1)

function activeClaim(rt: EvidenceRuntime, claimId: string): ClaimRecord | EvidenceRejection {
  const claim = rt.store.get('claims', claimId)
  if (claim === undefined) return rejectWith('claim_not_found', `主张不存在：${claimId}`)
  if (claim.state === 'withdrawn') return rejectWith('claim_withdrawn', '主张已撤回，不能再改')
  return claim
}

const blank = (text: string | undefined): boolean => text === undefined || text.trim().length === 0

// ------------------------------------------------------------------ 用户直接操作

export interface CreateClaimInput { readonly taskId: string; readonly text: string; readonly requestId: string }

export function createClaim(rt: EvidenceRuntime, input: CreateClaimInput): Promise<ClaimRecord | EvidenceRejection> {
  if (blank(input.text)) return Promise.resolve(rejectWith('invalid_text', '主张文本不能为空'))
  return rt.queue.run(async () => {
    const id = evidenceIdOf('clm', input.taskId, input.requestId)
    const existing = rt.store.get('claims', id)
    if (existing !== undefined) return existing
    const written = rt.store.get('claim_revisions', claimRevisionKeyOf(id, 1))
    if (written !== undefined) return pointTo(rt, written)
    const rev: ClaimRevisionRecord = { claim_id: id, task_id: input.taskId, rev: 1, text: input.text.trim(), kind: 'create', origin: 'user', request_id: input.requestId, approved_at: rt.now() }
    await rt.store.put('claim_revisions', rev)
    return pointTo(rt, rev)
  })
}

interface UserChange { readonly claimId: string; readonly requestId: string }
export interface ModifyClaimInput extends UserChange { readonly text: string }
export interface ReasonedChangeInput extends UserChange { readonly reason: string }

function userChange(rt: EvidenceRuntime, input: UserChange, kind: Exclude<ChangeKind, 'create'>, text: string | undefined, reason?: string): Promise<ClaimRevisionRecord | EvidenceRejection> {
  return rt.queue.run(async () => {
    const done = revisionsOf(rt, input.claimId).find(r => r.request_id === input.requestId)
    if (done !== undefined) return done
    const claim = activeClaim(rt, input.claimId)
    if ('ok' in claim) return claim
    const current = latestRevision(rt, claim.id)
    const rev = await appendRevision(rt, {
      claim_id: claim.id, task_id: claim.task_id, text: text ?? current?.text ?? '', kind, origin: 'user', request_id: input.requestId,
      ...(reason === undefined ? {} : { reason }),
    })
    if (kind === 'withdraw') await supersedePendingOf(rt, claim.id, rev.approved_at)
    return rev
  })
}

/** 撤回的主张不能再改：它仍 pending 的变更请求记 superseded（否则永远 pending、视图也不显示，F016-CODE-030）。 */
async function supersedePendingOf(rt: EvidenceRuntime, claimId: string, at: string): Promise<void> {
  for (const p of rt.store.list('claim_proposals')) {
    if (p.claim_id === claimId && p.state === 'pending') await rt.store.put('claim_proposals', { ...p, state: 'superseded', decided_at: at })
  }
}

export function modifyClaim(rt: EvidenceRuntime, input: ModifyClaimInput): Promise<ClaimRevisionRecord | EvidenceRejection> {
  if (blank(input.text)) return Promise.resolve(rejectWith('invalid_text', '主张文本不能为空'))
  return userChange(rt, input, 'modify', input.text.trim())
}

/** 撤回：revision 保留撤回时的文本，主张记为 withdrawn（此后不能再改）。 */
export function withdrawClaim(rt: EvidenceRuntime, input: ReasonedChangeInput): Promise<ClaimRevisionRecord | EvidenceRejection> {
  return userChange(rt, input, 'withdraw', undefined, input.reason)
}

/** 标为不适用：不参与三段（派生见 claim-status）；之后仍可改写使其恢复。 */
export function markNotApplicable(rt: EvidenceRuntime, input: ReasonedChangeInput): Promise<ClaimRevisionRecord | EvidenceRejection> {
  return userChange(rt, input, 'not_applicable', undefined, input.reason)
}

// ------------------------------------------------------------------ 成员提议 → 基线变更请求

export interface RecordProposalInput {
  readonly taskId: string
  readonly kind: ChangeKind
  readonly claimId?: string
  readonly text?: string
  readonly reason: string
  /** 在该建议 `claim_proposals` 里的序号（确定性 id）。 */
  readonly index: number
  readonly fromDispatchId: string
  readonly fromSuggestionId: string
}

/** 记一条变更请求（pending）；同一主张已有 pending 的请求 → 旧的记 superseded。 */
export function recordProposal(rt: EvidenceRuntime, input: RecordProposalInput): Promise<ClaimProposalRecord | EvidenceRejection> {
  return rt.queue.run(async () => {
    const id = evidenceIdOf('cpr', input.fromSuggestionId, String(input.index))
    const existing = rt.store.get('claim_proposals', id)
    if (existing !== undefined) return existing
    if (input.kind === 'create' ? input.claimId !== undefined || blank(input.text) : input.claimId === undefined || (input.kind === 'modify' && blank(input.text))) {
      return rejectWith('invalid_proposal', input.kind === 'create' ? '新建主张须给文本、不给主张 id' : `${input.kind} 须给主张 id${input.kind === 'modify' ? '与新文本' : ''}`)
    }
    if (input.claimId !== undefined) {
      const claim = activeClaim(rt, input.claimId)
      if ('ok' in claim) return claim
      if (claim.task_id !== input.taskId) return rejectWith('claim_not_in_task', `主张 ${input.claimId} 不属于本任务`)
    }
    const record: ClaimProposalRecord = {
      id, task_id: input.taskId, kind: input.kind, reason: input.reason, from_dispatch_id: input.fromDispatchId, from_suggestion_id: input.fromSuggestionId,
      state: 'pending', created_at: rt.now(),
      ...(input.claimId === undefined ? {} : { claim_id: input.claimId }), ...(blank(input.text) ? {} : { text: (input.text as string).trim() }),
    }
    await rt.store.put('claim_proposals', record)
    await supersedeOlder(rt, record)
    return record
  })
}

/** 同一主张的其它 pending 请求记 superseded（新建请求不涉及已有主张，不互相取代）。 */
async function supersedeOlder(rt: EvidenceRuntime, latest: ClaimProposalRecord): Promise<void> {
  if (latest.claim_id === undefined) return
  for (const p of rt.store.list('claim_proposals')) {
    if (p.id !== latest.id && p.claim_id === latest.claim_id && p.state === 'pending' && p.created_at <= latest.created_at) {
      await rt.store.put('claim_proposals', { ...p, state: 'superseded', decided_at: latest.created_at })
    }
  }
}

export interface DecideProposalInput { readonly proposalId: string; readonly requestId: string; readonly note?: string }

/** 批准：生成新 revision（origin member_proposal、带 proposal_id）→ 推指针 → 记决定。重复批准返回已生成的 revision。 */
export function approveProposal(rt: EvidenceRuntime, input: DecideProposalInput): Promise<ClaimRevisionRecord | EvidenceRejection> {
  return rt.queue.run(async () => {
    const p = rt.store.get('claim_proposals', input.proposalId)
    if (p === undefined) return rejectWith('proposal_not_found', `变更请求不存在：${input.proposalId}`)
    const applied = rt.store.list('claim_revisions').find(r => r.proposal_id === p.id)
    if (applied !== undefined) {
      await pointTo(rt, latestRevision(rt, applied.claim_id) ?? applied)
      if (p.state === 'pending') await decide(rt, p, 'approved', applied.approved_at, input.note)
      return applied
    }
    if (p.state !== 'pending') return rejectWith('proposal_not_pending', `变更请求已${p.state === 'superseded' ? '被更新的请求取代' : p.state === 'rejected' ? '被拒绝' : '处理'}`)
    let rev: ClaimRevisionRecord
    if (p.kind === 'create') {
      const claimId = evidenceIdOf('clm', p.task_id, `proposal:${p.id}`)
      rev = { claim_id: claimId, task_id: p.task_id, rev: 1, text: p.text ?? '', kind: 'create', origin: 'member_proposal', proposal_id: p.id, request_id: input.requestId, approved_at: rt.now() }
      await rt.store.put('claim_revisions', rev)
      await pointTo(rt, rev)
    } else {
      const claim = activeClaim(rt, p.claim_id ?? '')
      if ('ok' in claim) return claim
      rev = await appendRevision(rt, {
        claim_id: claim.id, task_id: claim.task_id, text: p.kind === 'modify' ? p.text ?? '' : latestRevision(rt, claim.id)?.text ?? '', kind: p.kind,
        origin: 'member_proposal', proposal_id: p.id, request_id: input.requestId, reason: p.reason,
      })
    }
    await decide(rt, p, 'approved', rev.approved_at, input.note)
    return rev
  })
}

/** 拒绝：保持原 revision。重复拒绝返回同一记录。 */
export function rejectProposal(rt: EvidenceRuntime, input: DecideProposalInput): Promise<ClaimProposalRecord | EvidenceRejection> {
  return rt.queue.run(async () => {
    const p = rt.store.get('claim_proposals', input.proposalId)
    if (p === undefined) return rejectWith('proposal_not_found', `变更请求不存在：${input.proposalId}`)
    if (p.state === 'rejected') return p
    if (p.state !== 'pending') return rejectWith('proposal_not_pending', '变更请求已处理')
    return decide(rt, p, 'rejected', rt.now(), input.note)
  })
}

async function decide(rt: EvidenceRuntime, p: ClaimProposalRecord, state: 'approved' | 'rejected', at: string, note: string | undefined): Promise<ClaimProposalRecord> {
  const record: ClaimProposalRecord = { ...p, state, decided_at: at, ...(note === undefined ? {} : { decision_note: note }) }
  await rt.store.put('claim_proposals', record)
  return record
}

// ------------------------------------------------------------------ 启动前推

/**
 * 启动对账：指针前推到已写的最新 revision（缺 claims 记录的补建）；已生成 revision 而仍 pending 的请求补记 approved；
 * 撤回的主张仍 pending 的请求记 superseded；同一主张多条 pending（崩在「写新请求 → 取代旧请求」之间）只留最新一条。幂等。
 */
export function forwardClaimPointers(rt: EvidenceRuntime): Promise<void> {
  return rt.queue.run(async () => {
    const latest = new Map<string, ClaimRevisionRecord>()
    for (const r of rt.store.list('claim_revisions')) {
      const prev = latest.get(r.claim_id)
      if (prev === undefined || r.rev > prev.rev) latest.set(r.claim_id, r)
    }
    for (const rev of [...latest.values()].sort((a, b) => a.approved_at.localeCompare(b.approved_at))) {
      const claim = rt.store.get('claims', rev.claim_id)
      if (claim === undefined || claim.current_rev < rev.rev) await pointTo(rt, rev)
    }
    const appliedBy = new Map(rt.store.list('claim_revisions').filter(r => r.proposal_id !== undefined).map(r => [r.proposal_id as string, r]))
    for (const p of rt.store.list('claim_proposals')) {
      const applied = appliedBy.get(p.id)
      if (p.state === 'pending' && applied !== undefined) await decide(rt, p, 'approved', applied.approved_at, undefined)
    }
    // 崩在「写撤回 revision → 取代其 pending 请求」之间：撤回的主张不再留 pending 请求。
    for (const claim of rt.store.list('claims')) {
      if (claim.state === 'withdrawn') await supersedePendingOf(rt, claim.id, latest.get(claim.id)?.approved_at ?? claim.created_at)
    }
    const pending = rt.store.list('claim_proposals').filter(p => p.state === 'pending' && p.claim_id !== undefined)
    for (const p of pending) {
      const newer = pending.find(o => o.claim_id === p.claim_id && (o.created_at > p.created_at || (o.created_at === p.created_at && o.id > p.id)))
      if (newer !== undefined) await rt.store.put('claim_proposals', { ...p, state: 'superseded', decided_at: newer.created_at })
    }
  })
}
