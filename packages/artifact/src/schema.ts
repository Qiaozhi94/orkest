/**
 * F015 DR-005 —— Artifact 插件自有 domain `orkest-artifact`（design §3「插件 domain」）。
 *
 * - `artifacts`：一个（任务, 路径）一个 Artifact，id 确定性派生（并发首登不会建出两个，静默失效 #8 同取向）；
 *   `current_revision` 是指针，可见点是 Revision 落盘（先写 Revision 再推指针，启动对账前推）。
 * - `revisions`：不可变；内容存 dsh `attachments`，记上游返回的完整 `FileAttachmentRef`（读取必须原样带回 `name`，
 *   上游去掉了目录部分，不能由路径重算）。幂等键 `<execution_id>:<path>`。
 * - `unregistered`：插件侧「未登记」的交付件（内容存储损坏、存出的内容寻址 id 与内容不符、后快照里读不到）：
 *   这些是**确定性失败**，不重试；资源视图据此显示「未登记：<原因>」。暂时性失败（Core 未就绪等）不记，下次对账重试。
 *
 * 静默失效 #2：本 domain 已进 `check:storage-optional` 快照，**此后新增字段一律 optional**（旧记录过不了新 schema 即被
 * 当作缺失，历史 revision 静默消失）。写入只经 `store.ts` 的先校验再写入口（与 #11 同理：上游 `put` 不校验 schema）。
 */
import { createHash } from 'node:crypto'

import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { SNAPSHOT_QUALITIES } from '@qiaozhi/orkest-contracts'
import { z } from 'zod'

/** 逻辑名（design / 报错里引用的名字）。 */
export const ARTIFACT_DOMAIN = 'orkest-artifact'

/** 落盘单元名：dsh 的 `UNIT_NAME_RE` 不允许连字符；改名 = 历史记录变成读不到也不报错的孤儿（测试锁死）。 */
export const ARTIFACT_UNIT = ARTIFACT_DOMAIN.replaceAll('-', '_')

/** 表名同属持久化布局（测试锁死）。 */
export const ARTIFACT_TABLES = { artifacts: 'artifacts', revisions: 'revisions', unregistered: 'unregistered' } as const
export type ArtifactTable = keyof typeof ARTIFACT_TABLES

const ATTACHMENT_ID = /^sha256:[0-9a-f]{64}$/u
const SHA256_HEX = /^[0-9a-f]{64}$/u
const iso = z.string().min(1)

/** dsh `FileAttachmentRef` 的落盘形状（`attachmentId` = `sha256:<64 位小写 hex>`）。 */
export const attachmentRefSchema = z.object({
  attachmentId: z.string().regex(ATTACHMENT_ID, 'attachmentId 须为 sha256:<64 位小写 hex>'),
  name: z.string().min(1),
  bytes: z.number().int().min(0),
})

export const ARTIFACT_STATES = ['active', 'retired'] as const
export const REVISION_SOURCES = ['member_declared', 'user_registered'] as const
export const CONTENT_ORIGINS = ['snapshot', 'capture'] as const
/** 插件侧未登记的原因（Core 结算阶段的拒绝在 `DeclaredResult.rejected`，不在这里重复）。 */
export const UNREGISTERED_REASONS = ['store_corrupt', 'content_mismatch', 'not_readable'] as const

export const artifactRecordSchemas = {
  artifacts: z.object({
    id: z.string().regex(/^art_[0-9a-f]{20}$/u),
    task_id: z.string().min(1),
    /** POSIX 相对路径，只作路标。 */
    source_path: z.string().min(1),
    title: z.string().min(1),
    kind: z.enum(['file']),
    current_revision: z.number().int().min(1),
    state: z.enum(ARTIFACT_STATES),
    created_at: iso,
    updated_at: iso,
  }),
  revisions: z.object({
    artifact_id: z.string().regex(/^art_[0-9a-f]{20}$/u),
    rev: z.number().int().min(1),
    task_id: z.string().min(1),
    path: z.string().min(1),
    title: z.string().min(1),
    sha256: z.string().regex(SHA256_HEX),
    bytes: z.number().int().min(0),
    attachment_ref: attachmentRefSchema,
    execution_id: z.string().min(1),
    dispatch_id: z.string().min(1),
    before_tree: z.string().min(1).optional(),
    after_tree: z.string().min(1).optional(),
    source: z.enum(REVISION_SOURCES),
    content_origin: z.enum(CONTENT_ORIGINS),
    snapshot_quality: z.enum(SNAPSHOT_QUALITIES),
    same_as_rev: z.number().int().min(1).optional(),
    idempotency_key: z.string().min(1),
    created_at: iso,
  }),
  unregistered: z.object({
    id: z.string().regex(/^unr_[0-9a-f]{24}$/u),
    idempotency_key: z.string().min(1),
    task_id: z.string().min(1),
    execution_id: z.string().min(1),
    dispatch_id: z.string().min(1),
    path: z.string().min(1),
    title: z.string().min(1).optional(),
    reason: z.enum(UNREGISTERED_REASONS),
    detail: z.string().optional(),
    created_at: iso,
  }),
}

export type ArtifactRecord = z.infer<typeof artifactRecordSchemas.artifacts>
export type RevisionRecord = z.infer<typeof artifactRecordSchemas.revisions>
export type UnregisteredRecord = z.infer<typeof artifactRecordSchemas.unregistered>
export type UnregisteredReason = UnregisteredRecord['reason']

export interface ArtifactRecordOf {
  readonly artifacts: ArtifactRecord
  readonly revisions: RevisionRecord
  readonly unregistered: UnregisteredRecord
}

/**
 * 域声明：模块加载即校验名字与版本。`per-record`：revision 只增不改，逐条落一个文件，写放大不随历史增长。
 * `invalidRecords` 保持默认的「拒绝」（不选 backup-and-skip）：revision 是回执、是权威数据，一条读不懂的记录宁可让插件
 * 起不来（availability 报出来），也不能被静默挪走。
 */
export const ARTIFACT_DOMAIN_SPEC = defineDomain({
  name: ARTIFACT_UNIT,
  version: 1,
  /** 首个 schema：没有可兼容的旧版本。 */
  compatibleVersions: [],
  layout: 'per-record',
  tables: {
    artifacts: domainTable<string, ArtifactRecord>(artifactRecordSchemas.artifacts),
    revisions: domainTable<string, RevisionRecord>(artifactRecordSchemas.revisions),
    unregistered: domainTable<string, UnregisteredRecord>(artifactRecordSchemas.unregistered),
  },
})

const sha256Hex = (text: string): string => createHash('sha256').update(text).digest('hex')

/** Artifact id：`art_` + sha256(task_id + '\0' + source_path) 前 20 位 hex（确定性，同一任务同一路径只有一个）。 */
export function artifactIdOf(taskId: string, sourcePath: string): string {
  return `art_${sha256Hex(`${taskId}\0${sourcePath}`).slice(0, 20)}`
}

/** revision 记录键（json 后端要求 `[A-Za-z0-9_-]+`）。 */
export function revisionKeyOf(artifactId: string, rev: number): string {
  return `${artifactId}-${String(rev)}`
}

/** 幂等键：同一（执行, 路径）只登记一次。 */
export function idempotencyKeyOf(executionId: string, path: string): string {
  return `${executionId}:${path}`
}

/** 未登记记录的键（幂等键含 `:` 与 `/`，不能直接当记录键）。 */
export function unregisteredKeyOf(idempotencyKey: string): string {
  return `unr_${sha256Hex(idempotencyKey).slice(0, 24)}`
}

/** 每张表的记录键。 */
export function recordKeyOf<T extends ArtifactTable>(table: T, record: ArtifactRecordOf[T]): string {
  if (table === 'artifacts') return (record as ArtifactRecord).id
  if (table === 'revisions') return revisionKeyOf((record as RevisionRecord).artifact_id, (record as RevisionRecord).rev)
  return (record as UnregisteredRecord).id
}
