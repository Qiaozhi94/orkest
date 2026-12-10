/**
 * F016 DR-001 —— Evidence 插件自有 domain `orkest-evidence`（design §3「插件 domain」）。
 *
 * 主张、主张 revision、基线变更请求、论证、证据链接、Finding 与其事件、命令证据、验收结论、「上次查看」标记。除 `claims`
 * （指针 `current_rev`）、`claim_proposals`（决定）与 `seen_marks` 外都不可变；一致性靠插件内串行队列与「先写子记录、后推指针」
 * （`claim_revisions` 先于 `claims.current_rev`，启动时前推）。
 *
 * 静默失效 #2：本 domain 进 `check:storage-optional` 快照，**此后新增字段一律 optional**。写入只经 `store.ts` 的先校验再写
 * 入口（与 #11 同理：上游 `put` 不校验 schema）。
 */
import { createHash } from 'node:crypto'

import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { z } from 'zod'

/** 逻辑名（design / 报错里引用的名字）。 */
export const EVIDENCE_DOMAIN = 'orkest-evidence'

/** 落盘单元名：dsh 的 `UNIT_NAME_RE` 不允许连字符；改名 = 历史记录变成读不到也不报错的孤儿（测试锁死）。 */
export const EVIDENCE_UNIT = EVIDENCE_DOMAIN.replaceAll('-', '_')

/** 表名同属持久化布局（测试锁死）。 */
export const EVIDENCE_TABLES = {
  claims: 'claims', claim_revisions: 'claim_revisions', claim_proposals: 'claim_proposals', arguments: 'arguments',
  evidence_links: 'evidence_links', findings: 'findings', finding_events: 'finding_events', command_checks: 'command_checks',
  acceptances: 'acceptances', seen_marks: 'seen_marks',
} as const
export type EvidenceTable = keyof typeof EVIDENCE_TABLES

export const CLAIM_STATES = ['active', 'withdrawn'] as const
export const CLAIM_CHANGE_KINDS = ['create', 'modify', 'not_applicable', 'withdraw'] as const
export const CLAIM_ORIGINS = ['user', 'member_proposal'] as const
export const PROPOSAL_STATES = ['pending', 'approved', 'rejected', 'superseded'] as const
export const STANCES = ['supports', 'refutes'] as const
export const LINK_ORIGINS = ['claim_result', 'execute_check', 'user'] as const
export const SEVERITIES = ['blocking', 'major', 'minor', 'info'] as const
export const FINDING_EVENT_TYPES = ['sent', 'acknowledged', 'fixed', 'disputed', 'resolved', 'dismissed', 'reopened', 'note'] as const
export const COMMAND_RESULTS = ['passed', 'failed', 'modified', 'missing', 'unknown'] as const
export const CHECK_VERDICTS = ['pass', 'fail', 'incomplete', 'unknown'] as const
export const FAILURE_CLASSES = ['impl_error', 'test_error', 'env_error', 'design_defect'] as const
export const ACCEPTANCE_DECISIONS = ['accepted', 'rejected'] as const
/** 主张的派生状态（spec §5；只在验收记录里冻结，平时不落盘）。✓ verified / ◐ pending / ⚠ unsupported、failed。 */
export const CLAIM_STATUSES = ['verified', 'pending', 'unsupported', 'failed', 'not_applicable', 'withdrawn'] as const
export const ANCHOR_NONE_REASONS = ['no_artifact', 'floating_ref', 'out_of_scope', 'not_found', 'missing', 'hash_mismatch', 'retired', 'incompatible', 'artifact_unavailable', 'lines_out_of_range'] as const

const iso = z.string().min(1)
const id = (prefix: string) => z.string().regex(new RegExp(`^${prefix}_[0-9a-f]{20,32}$`, 'u'))
/** `dispatch:<id>` 或 `user`。 */
const actor = z.string().regex(/^(user|dispatch:[A-Za-z0-9_-]+)$/u)
const artifactRef = z.string().regex(/^artifact:[A-Za-z0-9_-]+@[1-9][0-9]*$/u)
const lineRange = z.object({ start: z.number().int().min(1), end: z.number().int().min(1) })

export const findingAnchorSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('hunk'), artifact: artifactRef, path: z.string().min(1), hunkHash: z.string().regex(/^[0-9a-f]{16}$/u), lines: lineRange.extend({ side: z.enum(['old', 'new']) }) }),
  z.object({ kind: z.literal('lines'), artifact: artifactRef, path: z.string().min(1), lines: lineRange.extend({ side: z.literal('new') }) }),
  z.object({ kind: z.literal('none'), reason: z.enum(ANCHOR_NONE_REASONS) }),
])

export const evidenceRecordSchemas = {
  claims: z.object({
    id: id('clm'), task_id: z.string().min(1), order: z.number().int().min(0), current_rev: z.number().int().min(1),
    state: z.enum(CLAIM_STATES), created_at: iso,
  }),
  claim_revisions: z.object({
    /** 所属任务：新建主张时 revision 先于 claims 记录落盘，崩在两步之间时启动据此补建主张。 */
    claim_id: id('clm'), task_id: z.string().min(1), rev: z.number().int().min(1), text: z.string(), kind: z.enum(CLAIM_CHANGE_KINDS),
    reason: z.string().optional(), origin: z.enum(CLAIM_ORIGINS), proposal_id: id('cpr').optional(),
    /** 用户操作的请求 id（同一请求重复提交返回已有 revision）。 */
    request_id: z.string().min(1).optional(), approved_at: iso,
  }),
  claim_proposals: z.object({
    id: id('cpr'), claim_id: id('clm').optional(), task_id: z.string().min(1), kind: z.enum(CLAIM_CHANGE_KINDS), text: z.string().optional(),
    reason: z.string(), from_dispatch_id: z.string().min(1), from_suggestion_id: z.string().min(1), state: z.enum(PROPOSAL_STATES),
    created_at: iso, decided_at: iso.optional(), decision_note: z.string().optional(),
  }),
  arguments: z.object({
    id: id('arg'), claim_id: id('clm'), claim_rev: z.number().int().min(1), text: z.string(), author: actor, created_at: iso,
  }),
  evidence_links: z.object({
    id: id('evl'), claim_id: id('clm'), claim_rev: z.number().int().min(1), stance: z.enum(STANCES), ref: z.string().min(1),
    origin: z.enum(LINK_ORIGINS), from_dispatch_id: z.string().min(1).optional(), self_report: z.boolean(), note: z.string().optional(), created_at: iso,
  }),
  findings: z.object({
    id: id('fnd'), task_id: z.string().min(1), author: actor, severity: z.enum(SEVERITIES), body: z.string(), claim_id: id('clm').optional(),
    anchor: findingAnchorSchema, subject_dispatch_id: z.string().min(1).optional(), from_suggestion_id: z.string().min(1).optional(),
    idempotency_key: z.string().min(1),
    /** 受理时的说明（如「关联主张不属于本任务，已去掉关联」）。 */
    intake_note: z.string().optional(), created_at: iso,
  }),
  finding_events: z.object({
    id: id('fev'), finding_id: id('fnd'), type: z.enum(FINDING_EVENT_TYPES), by: actor, note: z.string().optional(),
    revision_ref: z.string().min(1).optional(), idempotency_key: z.string().min(1), at: iso,
  }),
  command_checks: z.object({
    execution_id: z.string().min(1), dispatch_id: z.string().min(1), executor_id: z.string().min(1),
    plan: z.array(z.object({ command: z.string(), purpose: z.string().optional(), claim_ids: z.array(z.string()).optional() })),
    items: z.array(z.object({
      command: z.string(), result: z.enum(COMMAND_RESULTS), exit_code: z.number().int().optional(), denied: z.boolean().optional(),
      call_id: z.string().optional(), observed: z.string().optional(), output_excerpt: z.string().optional(),
    })),
    extra_calls: z.array(z.object({ call_id: z.string(), command: z.string(), exit_code: z.number().int().optional() })),
    verdict: z.enum(CHECK_VERDICTS), member_class: z.enum(FAILURE_CLASSES).optional(), member_claimed: z.string().optional(),
    divergent: z.boolean(), checked_at: iso,
  }),
  acceptances: z.object({
    id: id('acc'), task_id: z.string().min(1), verdict: z.enum(ACCEPTANCE_DECISIONS), note: z.string(),
    claims: z.array(z.object({ claim_id: id('clm'), rev: z.number().int().min(1), status: z.enum(CLAIM_STATUSES), evidence_link_ids: z.array(id('evl')) })),
    covered_dispatch_ids: z.array(z.string().min(1)), confirmed_non_verified: z.boolean(), request_id: z.string().min(1), decided_at: iso,
  }),
  seen_marks: z.object({ task_id: z.string().min(1), viewer: z.string().min(1), seen_at: iso }),
}

export type EvidenceRecordOf = { readonly [T in EvidenceTable]: z.infer<(typeof evidenceRecordSchemas)[T]> }
export type ClaimRecord = EvidenceRecordOf['claims']
export type ClaimRevisionRecord = EvidenceRecordOf['claim_revisions']
export type ClaimProposalRecord = EvidenceRecordOf['claim_proposals']
export type ArgumentRecord = EvidenceRecordOf['arguments']
export type EvidenceLinkRecord = EvidenceRecordOf['evidence_links']
export type FindingRecord = EvidenceRecordOf['findings']
export type FindingEventRecord = EvidenceRecordOf['finding_events']
export type CommandCheckRecord = EvidenceRecordOf['command_checks']
export type AcceptanceRecord = EvidenceRecordOf['acceptances']
export type SeenMarkRecord = EvidenceRecordOf['seen_marks']
export type FindingAnchor = z.infer<typeof findingAnchorSchema>

/**
 * 域声明。`per-record`：大多数记录只增不改，逐条落一个文件。`invalidRecords` 保持默认的「拒绝」：证据与验收是回执，
 * 一条读不懂的记录宁可让插件起不来（availability 报出来），也不能被静默挪走。
 */
export const EVIDENCE_DOMAIN_SPEC = defineDomain({
  name: EVIDENCE_UNIT,
  version: 1,
  /** 首个 schema：没有可兼容的旧版本。 */
  compatibleVersions: [],
  layout: 'per-record',
  tables: {
    claims: domainTable<string, ClaimRecord>(evidenceRecordSchemas.claims),
    claim_revisions: domainTable<string, ClaimRevisionRecord>(evidenceRecordSchemas.claim_revisions),
    claim_proposals: domainTable<string, ClaimProposalRecord>(evidenceRecordSchemas.claim_proposals),
    arguments: domainTable<string, ArgumentRecord>(evidenceRecordSchemas.arguments),
    evidence_links: domainTable<string, EvidenceLinkRecord>(evidenceRecordSchemas.evidence_links),
    findings: domainTable<string, FindingRecord>(evidenceRecordSchemas.findings),
    finding_events: domainTable<string, FindingEventRecord>(evidenceRecordSchemas.finding_events),
    command_checks: domainTable<string, CommandCheckRecord>(evidenceRecordSchemas.command_checks),
    acceptances: domainTable<string, AcceptanceRecord>(evidenceRecordSchemas.acceptances),
    seen_marks: domainTable<string, SeenMarkRecord>(evidenceRecordSchemas.seen_marks),
  },
})

const sha256Hex = (text: string): string => createHash('sha256').update(text).digest('hex')

/** 确定性 id：`<prefix>_` + sha256(各段以 \0 连接) 前 24 位 hex（#8 同取向：同一来源只有一条）。 */
export function evidenceIdOf(prefix: 'clm' | 'cpr' | 'arg' | 'evl' | 'fnd' | 'fev' | 'acc', ...parts: readonly string[]): string {
  return `${prefix}_${sha256Hex(parts.join('\0')).slice(0, 24)}`
}

/** 记录键须为 `[A-Za-z0-9_-]+`（json 后端）。含其它字符的复合键先哈希。 */
const safeKey = (raw: string): string => (/^[A-Za-z0-9_-]+$/u.test(raw) ? raw : `k_${sha256Hex(raw).slice(0, 32)}`)

/** 每张表的记录键。 */
export function recordKeyOf<T extends EvidenceTable>(table: T, record: EvidenceRecordOf[T]): string {
  switch (table) {
    case 'claim_revisions': { const r = record as ClaimRevisionRecord; return `${r.claim_id}-${String(r.rev)}` }
    case 'command_checks': return safeKey((record as CommandCheckRecord).execution_id)
    case 'seen_marks': { const r = record as SeenMarkRecord; return safeKey(`${r.task_id}\0${r.viewer}`) }
    default: return (record as { id: string }).id
  }
}

/** `seen_marks` / `command_checks` 按自然键取记录时用的键。 */
export const seenMarkKeyOf = (taskId: string, viewer: string): string => safeKey(`${taskId}\0${viewer}`)
export const commandCheckKeyOf = (executionId: string): string => safeKey(executionId)
export const claimRevisionKeyOf = (claimId: string, rev: number): string => `${claimId}-${String(rev)}`
