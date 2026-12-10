/**
 * F015 T023（FR-007 / AC-009）—— 解析与取差（design §4「orkest-artifact 服务」、§5「revision 读取（插件）」）。
 *
 * - `resolveArtifact(ref, { purpose, taskId })`：`dispatch` 只收 `artifact:<id>@<rev>`；`read` 的浮动引用解析到当前 revision。
 *   对照 system-design §8 resolver 的五类：不存在 `not_found`、越权 `out_of_scope`、数据损坏 `missing` / `hash_mismatch`；
 *   **未安装 / 版本不兼容**由消费方先查 `orkestCapabilities` 的 availability——插件不在时本服务根本不存在，故不由这里返回。
 * - 上游只在流**末尾**校验完整性（T003：篡改后全部分块先交出、末尾才抛 `ATTACHMENT_CORRUPT`），所以正文一律先完整读进缓冲，
 *   读完、未报错、且 sha256 与字节数和 revision 记录一致才交出；任何失败的结果都**不带内容**。
 * - `diffOf(ref, { taskId })`：capture 来源 → `no_baseline`（不问 Core）；否则交给 Core 的 `revisionDiff`（新增文件 Core 以空为基线），
 *   Core 报 `no_snapshot`（前快照失败 / 跳过）→ `no_baseline`，其余拒绝 → `unavailable`。
 */
import { createHash } from 'node:crypto'

import type { WorkspaceFileDiff, WorkspaceReadRejection } from '@qiaozhi/orkest-contracts'

import { MAX_REVISION_BYTES, attachmentCodeOf, describe } from './content.ts'
import type { ArtifactRuntime } from './ports.ts'
import { artifactRefOf, parseArtifactRef } from './refs.ts'
import type { ArtifactRecord, RevisionRecord, UnregisteredRecord } from './schema.ts'

export type ResolvePurpose = 'read' | 'dispatch'

export type LookupFailureStatus = 'not_found' | 'out_of_scope' | 'floating_rejected' | 'retired'

export type ResolveResult =
  | { readonly status: 'ready'; readonly ref: string; readonly artifact: ArtifactRecord; readonly revision: RevisionRecord; readonly content: Uint8Array }
  | { readonly status: LookupFailureStatus | 'missing' | 'hash_mismatch'; readonly message: string }

export type DiffOfResult =
  | { readonly status: 'ok'; readonly ref: string; readonly diff: WorkspaceFileDiff | { readonly kind: 'no_baseline' } }
  | { readonly status: LookupFailureStatus; readonly message: string }
  | { readonly status: 'unavailable'; readonly code: WorkspaceReadRejection['code']; readonly message: string }

export interface ArtifactListing {
  readonly artifacts: readonly { readonly artifact: ArtifactRecord; readonly revisions: readonly RevisionRecord[] }[]
  readonly unregistered: readonly UnregisteredRecord[]
}

type Located = { readonly ok: true; readonly artifact: ArtifactRecord; readonly revision: RevisionRecord } | { readonly ok: false; readonly status: LookupFailureStatus; readonly message: string }

/** 引用 → (Artifact, revision)，含用途与任务范围判定。 */
function locate(rt: ArtifactRuntime, ref: string, purpose: ResolvePurpose, taskId: string): Located {
  const parsed = parseArtifactRef(ref)
  if (parsed === undefined) return { ok: false, status: 'not_found', message: `不是 Artifact 引用：${ref}` }
  if (purpose === 'dispatch' && parsed.rev === undefined) return { ok: false, status: 'floating_rejected', message: `派工 / 验收只收带 revision 的引用：${ref}` }
  const artifact = rt.store.artifact(parsed.artifactId)
  if (artifact === undefined) return { ok: false, status: 'not_found', message: `Artifact ${parsed.artifactId} 不存在` }
  if (artifact.task_id !== taskId) return { ok: false, status: 'out_of_scope', message: `Artifact ${parsed.artifactId} 不属于任务 ${taskId}` }
  if (artifact.state === 'retired') return { ok: false, status: 'retired', message: `Artifact ${parsed.artifactId} 已退役` }
  const rev = parsed.rev ?? artifact.current_revision
  const revision = rt.store.revision(artifact.id, rev)
  if (revision === undefined) return { ok: false, status: 'not_found', message: `${artifactRefOf(artifact.id, rev)} 不存在` }
  return { ok: true, artifact, revision }
}

export type LookupResult =
  | { readonly status: 'ready'; readonly ref: string; readonly artifact: ArtifactRecord; readonly revision: RevisionRecord }
  | { readonly status: LookupFailureStatus; readonly message: string }

/** 只查记录、不读内容（回执字段如 `bytes` 足以先做判断时用；F015-CODE-017）。判定与 {@link resolveArtifact} 相同。 */
export function lookupArtifact(rt: ArtifactRuntime, ref: string, opts: { readonly purpose: ResolvePurpose; readonly taskId: string }): LookupResult {
  const found = locate(rt, ref, opts.purpose, opts.taskId)
  if (!found.ok) return { status: found.status, message: found.message }
  return { status: 'ready', ref: artifactRefOf(found.artifact.id, found.revision.rev), artifact: found.artifact, revision: found.revision }
}

type Verified = { readonly ok: true; readonly content: Uint8Array } | { readonly ok: false; readonly status: 'missing' | 'hash_mismatch'; readonly message: string }

/** 读完整个流并校验；读完之前不交出任何字节。 */
async function readVerified(rt: ArtifactRuntime, revision: RevisionRecord, signal?: AbortSignal): Promise<Verified> {
  const parts: Uint8Array[] = []
  let total = 0
  try {
    for await (const chunk of rt.attachments.readFileStream(revision.attachment_ref, signal)) {
      total += chunk.byteLength
      if (total > Math.max(revision.bytes, 0) || total > MAX_REVISION_BYTES) return { ok: false, status: 'hash_mismatch', message: `内容长于记录的 ${String(revision.bytes)} 字节` }
      parts.push(chunk)
    }
  } catch (error) {
    const code = attachmentCodeOf(error)
    if (code === 'ATTACHMENT_CORRUPT') return { ok: false, status: 'hash_mismatch', message: `内容校验失败：${describe(error)}` }
    if (code === 'ATTACHMENT_NOT_FOUND') return { ok: false, status: 'missing', message: `内容不在存储里：${describe(error)}` }
    if (code === 'INVALID_ATTACHMENT_REF') {
      rt.log.warn(`revision ${artifactRefOf(revision.artifact_id, revision.rev)} 的内容引用非法（记录损坏）：${describe(error)}`)
      return { ok: false, status: 'missing', message: `内容引用非法：${describe(error)}` }
    }
    throw error
  }
  const content = new Uint8Array(total)
  let offset = 0
  for (const part of parts) { content.set(part, offset); offset += part.byteLength }
  const hex = createHash('sha256').update(content).digest('hex')
  if (hex !== revision.sha256 || total !== revision.bytes) return { ok: false, status: 'hash_mismatch', message: `内容 sha256:${hex}（${String(total)} 字节）与回执不符` }
  return { ok: true, content }
}

export async function resolveArtifact(
  rt: ArtifactRuntime, ref: string, opts: { readonly purpose: ResolvePurpose; readonly taskId: string; readonly signal?: AbortSignal },
): Promise<ResolveResult> {
  const found = locate(rt, ref, opts.purpose, opts.taskId)
  if (!found.ok) return { status: found.status, message: found.message }
  const read = await readVerified(rt, found.revision, opts.signal)
  if (!read.ok) return { status: read.status, message: read.message }
  return { status: 'ready', ref: artifactRefOf(found.artifact.id, found.revision.rev), artifact: found.artifact, revision: found.revision, content: read.content }
}

export async function diffOf(rt: ArtifactRuntime, ref: string, opts: { readonly taskId: string; readonly signal?: AbortSignal }): Promise<DiffOfResult> {
  const found = locate(rt, ref, 'read', opts.taskId)
  if (!found.ok) return { status: found.status, message: found.message }
  const pinned = artifactRefOf(found.artifact.id, found.revision.rev)
  if (found.revision.content_origin === 'capture') return { status: 'ok', ref: pinned, diff: { kind: 'no_baseline' } }
  const diff = await rt.workspace.revisionDiff(found.revision.execution_id, found.revision.path, opts.signal)
  if ('ok' in diff && diff.ok === false) {
    if (diff.code === 'no_snapshot') return { status: 'ok', ref: pinned, diff: { kind: 'no_baseline' } }
    return { status: 'unavailable', code: diff.code, message: diff.message }
  }
  return { status: 'ok', ref: pinned, diff: diff as WorkspaceFileDiff }
}

/** 任务下的 Artifact（按创建先后）及其 revision（rev 升序），与插件侧未登记的交付件。 */
export function listArtifacts(rt: ArtifactRuntime, taskId: string): ArtifactListing {
  const artifacts = [...rt.store.artifacts(taskId)].sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id))
  return {
    artifacts: artifacts.map(artifact => ({ artifact, revisions: rt.store.revisions(artifact.id) })),
    unregistered: [...rt.store.unregistered(taskId)].sort((a, b) => a.created_at.localeCompare(b.created_at)),
  }
}
