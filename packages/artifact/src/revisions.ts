/**
 * F015 T021（FR-006 / FR-008 / FR-009）—— 交付件结算结果 → 不可变 revision（design §5「revision 生成（插件）」）。
 *
 * 一条结算结果在插件串行队列里走完：查幂等键 `<execution_id>:<path>`（命中即返回）→ 查「未登记」（确定性失败不重试）→
 * 取内容（{@link storeSnapshotContent} / {@link capturedContent}）→ 确定性 Artifact id → `rev` = 已落盘最大 + 1 →
 * **先写 Revision、再推 Artifact 指针**（可见点是 Revision 落盘；崩在两者之间由启动对账前推）→ `orkestOutputs.create` →
 * 刷新「产出 N」facet。OutputRef 以 `target_ref` 去重、facet 按主键 upsert，补做即可，所以它们失败只记 warn、不回滚。
 */
import { posix } from 'node:path'

import type { DeclaredResult, OutputsDeclaredEvent, SnapshotQuality, WorkspaceSnapshotState } from '@qiaozhi/orkest-contracts'

import { ARTIFACT_COUNT_FACET, ARTIFACT_OUTPUT_KIND } from './capability.ts'
import { capturedContent, describe, storeSnapshotContent } from './content.ts'
import type { StoredContent } from './content.ts'
import { isOutputsRejection } from './ports.ts'
import type { ArtifactRuntime } from './ports.ts'
import { artifactRefOf } from './refs.ts'
import { artifactIdOf, idempotencyKeyOf, unregisteredKeyOf } from './schema.ts'
import type { ArtifactRecord, RevisionRecord, UnregisteredRecord } from './schema.ts'

/** 一次登记的输入（成员声明与用户登记共用）。 */
export interface NewRevision {
  readonly taskId: string
  readonly executionId: string
  readonly dispatchId: string
  readonly path: string
  readonly title?: string
  readonly source: RevisionRecord['source']
  readonly contentOrigin: RevisionRecord['content_origin']
  readonly quality: SnapshotQuality
  readonly beforeTree?: string
  readonly afterTree?: string
}

export type RegisterOutcome =
  | { readonly kind: 'registered'; readonly created: boolean; readonly revision: RevisionRecord }
  | { readonly kind: 'unregistered'; readonly record: UnregisteredRecord }
  | { readonly kind: 'skipped'; readonly path: string; readonly detail: string }
  /** 确定性失败但调用方选择不记台账（用户登记：当场把原因还给用户）。 */
  | { readonly kind: 'rejected'; readonly failure: Extract<StoredContent, { ok: false; permanent: true }> }

/** 结算记录没带质量时按快照状态推（Core 正常都会带，见 `DeclaredResult.quality`）。 */
function fallbackQuality(state: WorkspaceSnapshotState): SnapshotQuality {
  if (state === 'late') return 'late'
  if (state === 'failed') return 'failed'
  if (state === 'skipped_not_git') return 'none'
  return 'ok'
}

/** 刷新任务的「产出 N」（按 active Artifact 计）。 */
export async function refreshCountFacet(rt: ArtifactRuntime, taskId: string): Promise<void> {
  const n = rt.store.artifacts(taskId).filter(a => a.state === 'active').length
  const res = await rt.facets.upsert({
    subject_kind: 'task', subject_id: taskId, facet_kind: ARTIFACT_COUNT_FACET, schema_version: 1, state_ref: `artifact:count:${taskId}`, summary: `产出 ${String(n)}`,
  })
  if (isOutputsRejection(res)) rt.log.warn(`任务 ${taskId} 的产出计数 facet 写入被拒（${res.code}）：${res.message}（下次启动对账重试）`)
}

/** 为一个 revision 建 OutputRef（Core 以 target_ref 去重，重复调用安全）。 */
export async function ensureOutputRef(rt: ArtifactRuntime, revision: RevisionRecord): Promise<void> {
  const res = await rt.outputs.create({
    kind: ARTIFACT_OUTPUT_KIND, target_ref: artifactRefOf(revision.artifact_id, revision.rev), title: revision.title,
    task_id: revision.task_id, dispatch_id: revision.dispatch_id, execution_id: revision.execution_id, source_path: revision.path,
  })
  if (isOutputsRejection(res)) rt.log.warn(`revision ${artifactRefOf(revision.artifact_id, revision.rev)} 的 OutputRef 写入被拒（${res.code}）：${res.message}（下次启动对账重试）`)
}

/** 分配 rev、先写 Revision 再推指针。只在队列任务里调用。 */
async function writeRevision(rt: ArtifactRuntime, input: NewRevision, content: Extract<StoredContent, { ok: true }>): Promise<RevisionRecord> {
  const artifactId = artifactIdOf(input.taskId, input.path)
  const prior = rt.store.revisions(artifactId)
  const last = prior.at(-1)
  const rev = (last?.rev ?? 0) + 1
  const now = rt.now()
  const revision: RevisionRecord = {
    artifact_id: artifactId, rev, task_id: input.taskId, path: input.path, title: input.title ?? posix.basename(input.path),
    sha256: content.sha256, bytes: content.bytes, attachment_ref: content.ref, execution_id: input.executionId, dispatch_id: input.dispatchId,
    ...(input.beforeTree === undefined ? {} : { before_tree: input.beforeTree }), ...(input.afterTree === undefined ? {} : { after_tree: input.afterTree }),
    source: input.source, content_origin: input.contentOrigin, snapshot_quality: input.quality,
    ...(last !== undefined && last.sha256 === content.sha256 ? { same_as_rev: last.rev } : {}),
    idempotency_key: idempotencyKeyOf(input.executionId, input.path), created_at: now,
  }
  await rt.store.put('revisions', revision)
  const existing = rt.store.artifact(artifactId)
  const artifact: ArtifactRecord = existing === undefined
    ? { id: artifactId, task_id: input.taskId, source_path: input.path, title: revision.title, kind: 'file', current_revision: rev, state: 'active', created_at: now, updated_at: now }
    : { ...existing, current_revision: Math.max(existing.current_revision, rev), ...(input.title === undefined ? {} : { title: input.title }), updated_at: now }
  await rt.store.put('artifacts', artifact)
  return revision
}

/**
 * 登记一条（在队列里）：幂等 → 未登记 → 取内容 → 落 revision → OutputRef 与 facet。
 * @param content - 取内容（只在需要时调用：幂等命中或已记未登记时不读、不存）。
 * @param opts.noteFailures - 确定性失败是否记进「未登记」台账（成员声明记；用户登记不记，直接返回 `rejected`）。
 */
export function registerRevision(
  rt: ArtifactRuntime, input: NewRevision, content: () => Promise<StoredContent>, opts: { readonly noteFailures?: boolean } = {},
): Promise<RegisterOutcome> {
  return rt.queue.run(async (): Promise<RegisterOutcome> => {
    const key = idempotencyKeyOf(input.executionId, input.path)
    const existing = rt.store.revisionByKey(key)
    if (existing !== undefined) return { kind: 'registered', created: false, revision: existing }
    const noted = rt.store.unregisteredByKey(key)
    if (noted !== undefined) return { kind: 'unregistered', record: noted }
    const got = await content()
    if (!got.ok) {
      if (!got.permanent) {
        rt.log.warn(`${key} 暂未登记（下次启动对账重试）：${got.detail}`)
        return { kind: 'skipped', path: input.path, detail: got.detail }
      }
      if (opts.noteFailures === false) return { kind: 'rejected', failure: got }
      const record: UnregisteredRecord = {
        id: unregisteredKeyOf(key), idempotency_key: key, task_id: input.taskId, execution_id: input.executionId, dispatch_id: input.dispatchId,
        path: input.path, ...(input.title === undefined ? {} : { title: input.title }), reason: got.reason, detail: got.detail, created_at: rt.now(),
      }
      await rt.store.put('unregistered', record)
      rt.log.warn(`${key} 未登记（${got.reason}，不重试）：${got.detail}`)
      return { kind: 'unregistered', record }
    }
    const revision = await writeRevision(rt, input, got)
    await ensureOutputRef(rt, revision)
    await refreshCountFacet(rt, input.taskId)
    return { kind: 'registered', created: true, revision }
  })
}

/** 一个执行已落的前 / 后快照树（事件不带，取自 `listDeclaredOutputs` 的同一执行条目）。 */
function treesOf(rt: ArtifactRuntime, executionId: string): { beforeTree?: string; afterTree?: string } {
  const entry = rt.workspace.listDeclaredOutputs().find(e => e.execution_id === executionId)
  return { ...(entry?.before_tree === undefined ? {} : { beforeTree: entry.before_tree }), ...(entry?.after_tree === undefined ? {} : { afterTree: entry.after_tree }) }
}

function inputOf(event: OutputsDeclaredEvent, result: DeclaredResult, trees: { beforeTree?: string; afterTree?: string }): NewRevision {
  return {
    taskId: event.task_id, executionId: event.execution_id, dispatchId: event.dispatch_id, path: result.path,
    ...(result.title === undefined ? {} : { title: result.title }), source: 'member_declared', contentOrigin: result.origin ?? 'snapshot',
    quality: result.quality ?? fallbackQuality(event.snapshot_state),
    // capture 来源的内容不在后快照树里：不记树，取差时判「无基线」。
    ...(result.origin === 'snapshot' ? trees : {}),
  }
}

/**
 * `orkest/outputs-declared` 事件（或对账条目）→ 逐条登记未被拒的结算结果。
 * @param trees - 对账条目自带前 / 后快照树；事件不带，缺省从 `listDeclaredOutputs` 查。
 */
export async function onOutputsDeclared(rt: ArtifactRuntime, event: OutputsDeclaredEvent, trees?: { beforeTree?: string; afterTree?: string }): Promise<readonly RegisterOutcome[]> {
  const pending = event.declared_results.filter(r => r.rejected === undefined && r.origin !== undefined)
  if (pending.length === 0) return []
  const known = trees ?? treesOf(rt, event.execution_id)
  const outcomes: RegisterOutcome[] = []
  for (const result of pending) {
    try {
      outcomes.push(await registerRevision(rt, inputOf(event, result, known), () => (result.origin === 'snapshot'
        ? storeSnapshotContent(rt, event.execution_id, result.path, result.blob)
        : Promise.resolve(capturedContent(result.capture_ref)))))
    } catch (error) {
      // 存储写失败等：本条跳过，下次启动对账重试（幂等）。
      rt.log.warn(`${idempotencyKeyOf(event.execution_id, result.path)} 登记失败：${describe(error)}`)
      outcomes.push({ kind: 'skipped', path: result.path, detail: describe(error) })
    }
  }
  return outcomes
}
