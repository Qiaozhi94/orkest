/**
 * F016 T020 — 证据链接、用户附注与论证（spec `FR-002`；design §3 `evidence_links` / `arguments`）。
 *
 * 链接与论证都不可变，记它所在的主张 revision（成员按冻结指令里的 `<id>@<rev>` 回报：给的 rev 与当前不同就只挂在那个 rev 下，
 * 不会支撑当前基线）。确定性 id 由调用方给的来源键派生（成员报告取（建议, 序号），执行核对取（执行, 主张），用户操作取请求 id），
 * 同一键重复写返回已有记录、不改写。引用须能按词表解析；引用所指对象是否存在 / 属于本任务由调用方按 Core 读接口校验。
 */
import { parseEvidenceRef } from './refs.ts'
import type { EvidenceRejection, EvidenceRuntime } from './runtime.ts'
import { rejectWith } from './runtime.ts'
import { evidenceIdOf } from './schema.ts'
import type { ArgumentRecord, ClaimRecord, EvidenceLinkRecord } from './schema.ts'

/** 主张存在、所给 rev 不超前（缺省取当前 rev）。 */
function claimAt(rt: EvidenceRuntime, claimId: string, rev: number | undefined): { claim: ClaimRecord; rev: number } | EvidenceRejection {
  const claim = rt.store.get('claims', claimId)
  if (claim === undefined) return rejectWith('claim_not_found', `主张不存在：${claimId}`)
  const at = rev ?? claim.current_rev
  if (at < 1 || at > claim.current_rev) return rejectWith('invalid_rev', `主张 ${claimId} 没有 r${String(at)}（当前 r${String(claim.current_rev)}）`)
  return { claim, rev: at }
}

export interface AttachEvidenceInput {
  readonly claimId: string
  /** 缺省取当前 revision。 */
  readonly rev?: number
  readonly stance: EvidenceLinkRecord['stance']
  readonly ref: string
  readonly origin: EvidenceLinkRecord['origin']
  readonly fromDispatchId?: string
  /** 来自实现行为派工的报告。 */
  readonly selfReport: boolean
  readonly note?: string
  /** 来源键（确定性 id）。 */
  readonly key: readonly string[]
}

export function attachEvidence(rt: EvidenceRuntime, input: AttachEvidenceInput): Promise<EvidenceLinkRecord | EvidenceRejection> {
  return rt.queue.run(() => attachInQueue(rt, input))
}

async function attachInQueue(rt: EvidenceRuntime, input: AttachEvidenceInput): Promise<EvidenceLinkRecord | EvidenceRejection> {
  const id = evidenceIdOf('evl', input.claimId, ...input.key)
  const existing = rt.store.get('evidence_links', id)
  if (existing !== undefined) return existing
  const parsed = parseEvidenceRef(input.ref)
  if (parsed.kind === 'unknown') return rejectWith('unresolvable_ref', `证据引用解析不了（${parsed.reason}）：${input.ref}`)
  const at = claimAt(rt, input.claimId, input.rev)
  if ('ok' in at) return at
  const record: EvidenceLinkRecord = {
    id, claim_id: input.claimId, claim_rev: at.rev, stance: input.stance, ref: input.ref, origin: input.origin, self_report: input.selfReport, created_at: rt.now(),
    ...(input.fromDispatchId === undefined ? {} : { from_dispatch_id: input.fromDispatchId }), ...(input.note === undefined ? {} : { note: input.note }),
  }
  await rt.store.put('evidence_links', record)
  return record
}

const isText = (v: unknown): v is string => typeof v === 'string' && v.trim() !== ''

/** 用户附注：一条挂在当前 revision 下、引用指向自己的链接（正文在链接记录上）。不能单独产生 ✓。 */
export function addUserNote(rt: EvidenceRuntime, input: { readonly claimId: string; readonly text: string; readonly requestId: string }): Promise<EvidenceLinkRecord | EvidenceRejection> {
  // 浏览器入参只有类型声明：缺字段 / 类型不对按 invalid_input 拒绝，不抛 TypeError（F016-CODE-062）。
  if (!isText(input.claimId) || !isText(input.requestId) || typeof input.text !== 'string') return Promise.resolve(rejectWith('invalid_input', 'claimId、requestId 与附注正文必填'))
  if (input.text.trim().length === 0) return Promise.resolve(rejectWith('invalid_text', '附注不能为空'))
  const id = evidenceIdOf('evl', input.claimId, input.requestId)
  return attachEvidence(rt, { claimId: input.claimId, stance: 'supports', ref: `note:${id}`, origin: 'user', selfReport: false, note: input.text.trim(), key: [input.requestId] })
}

export interface AddArgumentInput {
  readonly claimId: string
  readonly rev?: number
  readonly text: string
  /** `user` 或 `dispatch:<id>`。 */
  readonly author: string
  readonly key: readonly string[]
}

export function addArgument(rt: EvidenceRuntime, input: AddArgumentInput): Promise<ArgumentRecord | EvidenceRejection> {
  if (input.text.trim().length === 0) return Promise.resolve(rejectWith('invalid_text', '论证不能为空'))
  return rt.queue.run(async () => {
    const id = evidenceIdOf('arg', input.claimId, ...input.key)
    const existing = rt.store.get('arguments', id)
    if (existing !== undefined) return existing
    const at = claimAt(rt, input.claimId, input.rev)
    if ('ok' in at) return at
    const record: ArgumentRecord = { id, claim_id: input.claimId, claim_rev: at.rev, text: input.text.trim(), author: input.author, created_at: rt.now() }
    await rt.store.put('arguments', record)
    return record
  })
}
