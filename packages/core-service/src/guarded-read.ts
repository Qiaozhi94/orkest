/**
 * 根目录内的受校验读取（静默失效 #32）：F015 交付件落存与 F012 项目文件共用的后半段。
 *
 * 调用方先做自己的路径判定（F015 一律拒符号链接，F012 允许根内链接），`lstat` 之后交给这里：
 * 以 `O_NOFOLLOW | O_NONBLOCK` 打开（FIFO 不阻塞）——`O_NOFOLLOW` 只管最后一级——再经 `/proc/self/fd/<fd>` 取该 fd 的真实路径复核仍在根内，
 * 并对 fd 做 `fstat`：与 `lstat` 同一 inode、仍是普通文件（打开前一瞬的替换在这里拦下）。
 * `/proc/self/fd` 不可用（非 Linux）时 fail closed 记 `unreadable`——这一校验只在 Linux / WSL 上验证过。
 */
import { constants } from 'node:fs'
import type { Stats } from 'node:fs'
import { open, readlink } from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import { isAbsolute, relative, sep } from 'node:path'

/**
 * 读盘的打开参数（F015-CODE-004）：`O_NOFOLLOW` 不跟随最后一级符号链接；`O_NONBLOCK` 让 `lstat` 之后被换成 FIFO 的文件也立即返回
 * （否则 open 在线程池里永久阻塞、进程退不出），随后 `fstat` 判出不是普通文件而拒绝。对普通文件的读取没有影响。
 */
export const CAPTURE_OPEN_FLAGS = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK

export function inside(root: string, target: string): boolean {
  const rel = relative(root, target)
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
}

export type VerifiedOpen =
  | { readonly ok: true; readonly handle: FileHandle; readonly stat: Stats; readonly realPath: string }
  | { readonly ok: false; readonly rejected: 'symlink' | 'unreadable' | 'outside_workspace' | 'too_large' }

/**
 * 打开并复核。成功时调用方负责关闭 `handle`。
 * @param rootReal - 根目录的 realpath。
 * @param absolute - 要打开的路径（最后一级不得是符号链接）。
 * @param lst - 调用方校验时拿到的 `lstat` 结果。
 */
export async function openVerifiedFile(rootReal: string, absolute: string, lst: Stats, maxBytes: number): Promise<VerifiedOpen> {
  let handle: FileHandle
  try { handle = await open(absolute, CAPTURE_OPEN_FLAGS) } catch (error) {
    return { ok: false, rejected: (error as NodeJS.ErrnoException).code === 'ELOOP' ? 'symlink' : 'unreadable' }
  }
  const fail = async (rejected: 'unreadable' | 'outside_workspace' | 'too_large'): Promise<VerifiedOpen> => {
    await handle.close().catch(() => undefined)
    return { ok: false, rejected }
  }
  try {
    const realPath = await readlink(`/proc/self/fd/${handle.fd}`).catch(() => undefined)
    if (realPath === undefined) return await fail('unreadable')
    if (!inside(rootReal, realPath)) return await fail('outside_workspace')
    const stat = await handle.stat()
    if (!stat.isFile() || stat.ino !== lst.ino || stat.dev !== lst.dev) return await fail('unreadable')
    if (stat.size > maxBytes) return await fail('too_large')
    return { ok: true, handle, stat, realPath }
  } catch {
    return await fail('unreadable')
  }
}
