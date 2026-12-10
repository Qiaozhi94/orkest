/**
 * F015 T024（`FR-010`, `IR-004`）—— `orkestArtifacts` 浏览器 Remote 的委派逻辑（装饰器门面在 `remote.ts`，只进构建产物）。
 *
 * - `list`：插件服务的 Artifact / revision / 未登记项 → 视图投影；revision 带 Core OutputRef id（由持久引用确定性派生，
 *   与 Core `orkestOutputs.create` 同一函数），`task.view` 的 `focus.outputRefId` 据此定位。
 * - `revision` / `download`：一律经服务的 `resolve(ref, { purpose: 'read', taskId })`——读完整个流、sha256 与字节数核对后才交出；
 *   任何失败都**不带内容**。文本超过 2 MiB 截断（标注），下载超过 8 MiB（浏览器 unary 载荷上限，与 Core 补丁同值）拒绝——
 *   下载先按回执记录的 `bytes` 比上限，超限的不读内容。
 * - `registerFromChange`：原样委派，结果投影成 revision 视图。
 */
import { posix } from 'node:path'

import { outputRefIdOf } from '@qiaozhi/orkest-core-domain'

import type { RegisterFromChangeResult } from './register-change.ts'
import { artifactRefOf } from './refs.ts'
import type { ArtifactListing, LookupResult, ResolvePurpose, ResolveResult } from './resolve.ts'
import type { ArtifactRecord, RevisionRecord } from './schema.ts'
import type { ArtifactListView, RegisterFromChangeView, RevisionContentView, RevisionDownloadView, RevisionView } from './types.ts'

/** 资源视图正文的截断上限（design §4 `artifactRevision`：文本截断上限 2 MiB）。 */
export const BROWSER_TEXT_MAX_BYTES = 2 * 1024 * 1024
/** 浏览器下载上限（unary 载荷；与 Core `BROWSER_PATCH_MAX_BYTES` 同值）。 */
export const BROWSER_DOWNLOAD_MAX_BYTES = 8 * 1024 * 1024

/** 门面用到的 `orkestArtifacts` 服务子集（`service.ts`）。 */
export interface ArtifactsServiceLike {
  list(taskId: string): ArtifactListing
  lookup(ref: string, opts: { readonly purpose: ResolvePurpose; readonly taskId: string }): LookupResult
  resolve(ref: string, opts: { readonly purpose: ResolvePurpose; readonly taskId: string; readonly signal?: AbortSignal }): Promise<ResolveResult>
  registerFromChange(executionId: string, path: string, opts: { readonly taskId: string; readonly title?: string }): Promise<RegisterFromChangeResult>
}

export function revisionViewOf(artifact: Pick<ArtifactRecord, 'id'>, r: RevisionRecord): RevisionView {
  const ref = artifactRefOf(artifact.id, r.rev)
  return {
    artifactId: artifact.id, rev: r.rev, ref, outputRefId: outputRefIdOf(ref), title: r.title, path: r.path, createdAt: r.created_at,
    source: r.source, contentOrigin: r.content_origin, snapshotQuality: r.snapshot_quality, sha256: r.sha256, bytes: r.bytes,
    executionId: r.execution_id, dispatchId: r.dispatch_id, ...(r.same_as_rev === undefined ? {} : { sameAsRev: r.same_as_rev }),
  }
}

export function listViewOf(listing: ArtifactListing): ArtifactListView {
  return {
    artifacts: listing.artifacts.map(({ artifact, revisions }) => ({
      id: artifact.id, title: artifact.title, path: artifact.source_path, state: artifact.state, currentRevision: artifact.current_revision,
      revisions: [...revisions].sort((a, b) => b.rev - a.rev).map(r => revisionViewOf(artifact, r)),
    })),
    unregistered: listing.unregistered.map(u => ({
      path: u.path, reason: u.reason, executionId: u.execution_id, dispatchId: u.dispatch_id, createdAt: u.created_at,
      ...(u.detail === undefined ? {} : { detail: u.detail }),
    })),
  }
}

const MARKDOWN = /\.(?:md|markdown|mdx)$/iu
const SNIFF_BYTES = 8192

/** 能当文本显示：前 8 KiB 不含 NUL、整体是合法 UTF-8。 */
function decodeText(bytes: Uint8Array): string | undefined {
  if (bytes.subarray(0, SNIFF_BYTES).includes(0)) return undefined
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return undefined
  }
}

type Ready = Extract<ResolveResult, { status: 'ready' }>
type NotReady = Exclude<ResolveResult, { status: 'ready' }>

async function resolved(svc: ArtifactsServiceLike, input: { readonly taskId: string; readonly ref: string }): Promise<Ready | NotReady> {
  return svc.resolve(input.ref, { purpose: 'read', taskId: input.taskId })
}

export async function revisionContentOf(svc: ArtifactsServiceLike, input: { readonly taskId: string; readonly ref: string }): Promise<RevisionContentView> {
  const r = await resolved(svc, input)
  if (r.status !== 'ready') return { status: r.status, message: r.message }
  const bytes = r.content.byteLength
  const full = decodeText(r.content)
  if (full === undefined) return { status: 'ready', ref: r.ref, kind: 'binary', bytes }
  const kind = MARKDOWN.test(r.revision.path) ? 'markdown' : 'text'
  if (bytes <= BROWSER_TEXT_MAX_BYTES) return { status: 'ready', ref: r.ref, kind, text: full, truncated: false, bytes }
  // 截断按字节：末尾被切开的多字节字符以替换符收尾，不影响已校验的完整内容（下载拿全量）。
  const text = new TextDecoder('utf-8').decode(r.content.subarray(0, BROWSER_TEXT_MAX_BYTES))
  return { status: 'ready', ref: r.ref, kind, text, truncated: true, bytes }
}

const tooLarge = (bytes: number): RevisionDownloadView => (
  { status: 'too_large', message: `内容 ${String(bytes)} 字节，超过浏览器下载上限 ${String(BROWSER_DOWNLOAD_MAX_BYTES)} 字节` })

export async function revisionDownloadOf(svc: ArtifactsServiceLike, input: { readonly taskId: string; readonly ref: string }): Promise<RevisionDownloadView> {
  // 先按回执记录的字节数比上限（F015-CODE-017）：超限的不读内容（读一次至多 64 MiB）。
  const found = svc.lookup(input.ref, { purpose: 'read', taskId: input.taskId })
  if (found.status !== 'ready') return { status: found.status, message: found.message }
  if (found.revision.bytes > BROWSER_DOWNLOAD_MAX_BYTES) return tooLarge(found.revision.bytes)
  const r = await resolved(svc, input)
  if (r.status !== 'ready') return { status: r.status, message: r.message }
  if (r.content.byteLength > BROWSER_DOWNLOAD_MAX_BYTES) return tooLarge(r.content.byteLength)
  return { status: 'ready', ref: r.ref, name: posix.basename(r.revision.path), base64: Buffer.from(r.content).toString('base64'), bytes: r.content.byteLength }
}

export async function registerFromChangeViewOf(
  svc: ArtifactsServiceLike, input: { readonly taskId: string; readonly executionId: string; readonly path: string; readonly title?: string },
): Promise<RegisterFromChangeView> {
  const opts = input.title === undefined ? { taskId: input.taskId } : { taskId: input.taskId, title: input.title }
  const r = await svc.registerFromChange(input.executionId, input.path, opts)
  if (!r.ok) return { ok: false, code: r.code, message: r.message }
  return { ok: true, created: r.created, revision: revisionViewOf({ id: r.revision.artifact_id }, r.revision) }
}
