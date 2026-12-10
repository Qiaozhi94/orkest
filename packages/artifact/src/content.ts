/**
 * revision 内容的取得与落存（design §5「revision 生成（插件）」）。
 *
 * `snapshot` 来源：经 `orkestWorkspace.readFile` 取**后快照树**里的字节（不是工作区）→ 与结算记录的 blob 核对 → 流式存进
 * dsh `attachments` → 核对上游返回的 `attachmentId` 等于 `` `sha256:${流式 hex}` ``、字节数一致。
 *
 * 失败分两类：**确定性**（对象库里已存的同内容对象损坏 `ATTACHMENT_CORRUPT`——再存同样字节仍报错，T003 P10；内容寻址 id 与内容
 * 不符；后快照里读不到 / 超限）→ 调用方记「未登记」、不重试；**暂时性**（Core 未就绪、写失败、其它 I/O）→ 只跳过，下次对账重试。
 */
import { createHash } from 'node:crypto'
import { posix } from 'node:path'

import type { AttachmentRefLike, WorkspaceReadRejection } from '@qiaozhi/orkest-contracts'

import type { ArtifactRuntime } from './ports.ts'
import type { UnregisteredReason } from './schema.ts'

/** revision 内容上限（design §4 `readFile`：Artifact 插件取 revision 内容时上限 64 MiB）。 */
export const MAX_REVISION_BYTES = 64 * 1024 * 1024
const CHUNK = 64 * 1024

/** 上游 attachment 错误码（按 `code` 判别，不用 instanceof：跨包实例不同）。 */
export function attachmentCodeOf(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null)?.code
  return typeof code === 'string' ? code : undefined
}

export function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function* chunksOf(bytes: Uint8Array): AsyncIterable<Uint8Array> {
  for (let i = 0; i < bytes.byteLength; i += CHUNK) yield bytes.subarray(i, i + CHUNK)
}

export type StoredContent =
  | { readonly ok: true; readonly ref: AttachmentRefLike; readonly sha256: string; readonly bytes: number }
  | { readonly ok: false; readonly permanent: true; readonly reason: UnregisteredReason; readonly detail: string; readonly readCode?: WorkspaceReadRejection['code'] }
  | { readonly ok: false; readonly permanent: false; readonly detail: string }

const permanent = (reason: UnregisteredReason, detail: string, readCode?: WorkspaceReadRejection['code']): StoredContent => (
  { ok: false, permanent: true, reason, detail, ...(readCode === undefined ? {} : { readCode }) })

/** 读不到后快照内容的拒绝码里，哪些是确定性的（再读结果不会变）。 */
const PERMANENT_READ_CODES = new Set(['path_not_in_change_set', 'execution_not_found', 'no_snapshot', 'snapshot_incomplete', 'too_large'])

/**
 * 取一个执行后快照树里的文件并存进 attachments。
 * @param expectedBlob - 结算记录里的 blob（有则核对：同一执行的后快照不可变，对不上即记录与对象库不一致）。
 */
export async function storeSnapshotContent(rt: ArtifactRuntime, executionId: string, path: string, expectedBlob?: string): Promise<StoredContent> {
  const read = await rt.workspace.readFile(executionId, path, { maxBytes: MAX_REVISION_BYTES })
  if (!read.ok) {
    const detail = `后快照读取被拒（${read.code}）：${read.message}`
    return PERMANENT_READ_CODES.has(read.code) ? permanent('not_readable', detail, read.code) : { ok: false, permanent: false, detail }
  }
  if (expectedBlob !== undefined && read.blob !== expectedBlob) return permanent('content_mismatch', `后快照 blob ${read.blob} 与结算记录 ${expectedBlob} 不符`)
  const hex = createHash('sha256').update(read.bytes).digest('hex')
  let ref: AttachmentRefLike
  try {
    ref = await rt.attachments.saveFileStream({ data: chunksOf(read.bytes), name: posix.basename(path) })
  } catch (error) {
    const code = attachmentCodeOf(error)
    if (code === 'ATTACHMENT_CORRUPT') return permanent('store_corrupt', `内容存储损坏：${describe(error)}`)
    return { ok: false, permanent: false, detail: `内容存储失败（${code ?? 'unknown'}）：${describe(error)}` }
  }
  if (ref.attachmentId !== `sha256:${hex}` || ref.bytes !== read.bytes.byteLength) {
    return permanent('content_mismatch', `存出的引用 ${ref.attachmentId}（${String(ref.bytes)} 字节）与内容 sha256:${hex}（${String(read.bytes.byteLength)} 字节）不符`)
  }
  return { ok: true, ref, sha256: hex, bytes: read.bytes.byteLength }
}

/** capture 来源：Core 已落存的引用原样沿用；只核对形状（id 即内容 sha256）。 */
export function capturedContent(ref: AttachmentRefLike | undefined): StoredContent {
  const match = ref === undefined ? null : /^sha256:([0-9a-f]{64})$/u.exec(ref.attachmentId)
  if (ref === undefined || match === null) return permanent('content_mismatch', `capture 引用缺失或形状不对：${JSON.stringify(ref)}`)
  return { ok: true, ref: { attachmentId: ref.attachmentId, name: ref.name, bytes: ref.bytes }, sha256: match[1] as string, bytes: ref.bytes }
}
