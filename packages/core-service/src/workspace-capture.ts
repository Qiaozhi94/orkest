/**
 * F015 T031 — 覆盖范围外交付件的当场读盘落存（spec NFR-003；design §5「交付件结算」第 2 步；静默失效候选 3）。
 *
 * 读盘时重做全部校验，挡住「声明后换成指向工作区外（如 CLI 凭据）的符号链接」：
 * 1. `lstat`：普通文件，不是符号链接 / 目录；
 * 2. `realpath` 在工作区 realpath 之内（中间目录被换成符号链接时在这里拦下）；
 * 3. 以 `O_NOFOLLOW | O_NONBLOCK` 打开（FIFO 不阻塞）——`O_NOFOLLOW` 只管最后一级——再经 `/proc/self/fd/<fd>` 取该 fd 的真实路径复核仍在工作区内，
 *    并对 fd 做 `fstat`：与 `lstat` 同一 inode、仍是普通文件（打开前一瞬的替换在这里拦下）；
 * 4. 大小不超上限；流式存进 dsh `attachments`。
 * `/proc/self/fd` 不可用（非 Linux）时 fail closed 记 `unreadable`——这一校验只在 Linux / WSL 上验证过。
 */
import { lstat, realpath } from 'node:fs/promises'
import { basename, join } from 'node:path'

import type { AttachmentRefLike, DeclaredOutputSettleRejection } from '@qiaozhi/orkest-contracts'

import { inside, openVerifiedFile } from './guarded-read.ts'

export { CAPTURE_OPEN_FLAGS } from './guarded-read.ts'

/** 声明交付件的落存上限（64 MiB）。 */
export const MAX_DECLARED_OUTPUT_BYTES = 64 * 1024 * 1024

/** dsh `attachments` 服务（`AttachmentStore`）里本模块用到的最小面。 */
export interface AttachmentsLike {
  saveFileStream(input: { readonly data: AsyncIterable<Uint8Array>; readonly name?: string; readonly signal?: AbortSignal }): Promise<AttachmentRefLike>
}

export type CaptureOutcome =
  | { readonly ok: true; readonly ref: AttachmentRefLike }
  | { readonly ok: false; readonly rejected: DeclaredOutputSettleRejection }

/**
 * 读工作区里一个已声明的文件并落存。
 * @param workspaceReal - 工作区目录的 realpath。
 * @param path - 规范化后的 POSIX 相对路径（受理时已校验形状）。
 */
export async function captureDeclared(
  workspaceReal: string, path: string, attachments: AttachmentsLike | undefined, maxBytes: number = MAX_DECLARED_OUTPUT_BYTES,
): Promise<CaptureOutcome> {
  const absolute = join(workspaceReal, ...path.split('/'))
  const lst = await lstat(absolute).catch(() => undefined)
  if (lst === undefined) return { ok: false, rejected: 'not_found' }
  if (lst.isSymbolicLink()) return { ok: false, rejected: 'symlink' }
  if (lst.isDirectory()) return { ok: false, rejected: 'is_directory' }
  if (!lst.isFile()) return { ok: false, rejected: 'unreadable' }
  const real = await realpath(absolute).catch(() => undefined)
  if (real === undefined) return { ok: false, rejected: 'unreadable' }
  if (!inside(workspaceReal, real)) return { ok: false, rejected: 'outside_workspace' }
  if (lst.size > maxBytes) return { ok: false, rejected: 'too_large' }
  if (attachments === undefined) return { ok: false, rejected: 'store_unavailable' }
  const opened = await openVerifiedFile(workspaceReal, absolute, lst, maxBytes)
  if (!opened.ok) return { ok: false, rejected: opened.rejected }
  const { handle, stat: st } = opened
  try {
    const stream = handle.createReadStream({ autoClose: false, end: Math.max(0, st.size - 1) })
    try {
      const ref = await attachments.saveFileStream({ data: st.size === 0 ? empty() : stream, name: basename(path) })
      return { ok: true, ref }
    } catch (error) {
      return { ok: false, rejected: (error as { code?: unknown }).code === 'ATTACHMENT_CORRUPT' ? 'store_corrupt' : 'unreadable' }
    } finally { stream.destroy() }
  } finally { await handle.close().catch(() => undefined) }
}

async function* empty(): AsyncIterable<Uint8Array> {
  // 空文件：不读 fd（createReadStream 的 end = -1 会报错）。
}
