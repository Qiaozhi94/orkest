/**
 * F055-CODE-003：受管私有目录内的安全定向删除校验。
 * 校验基目录、每一段父目录与目标文件均非符号链接，且真实路径严格落在已验证的受管根内，杜绝 symlink 逃逸。
 */

import { existsSync, lstatSync, realpathSync, rmSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'

export type SafeUnlinkResult =
  | { readonly ok: true; readonly deleted: boolean }
  | { readonly ok: false; readonly reason: string }

function isInsideRoot(targetReal: string, rootReal: string): boolean {
  return targetReal === rootReal || targetReal.startsWith(`${rootReal}${sep}`)
}

export function safeUnlinkManagedFile(baseDir: string, relPath: string, allowedRoot?: string): SafeUnlinkResult {
  if (!existsSync(baseDir)) {
    return { ok: false, reason: `受管私有目录不存在：${baseDir}` }
  }
  let baseLstat
  try { baseLstat = lstatSync(baseDir) } catch { return { ok: false, reason: `无法读取受管目录属性：${baseDir}` } }
  if (baseLstat.isSymbolicLink() || !baseLstat.isDirectory()) {
    return { ok: false, reason: `受管基目录为符号链接或非普通目录，已拒绝清理：${baseDir}` }
  }
  let baseReal: string
  try { baseReal = realpathSync(baseDir) } catch { return { ok: false, reason: `无法解析受管基目录真实路径：${baseDir}` } }

  if (allowedRoot !== undefined && allowedRoot.trim().length > 0) {
    let rootReal: string
    try { rootReal = realpathSync(allowedRoot) } catch { rootReal = resolve(allowedRoot) }
    if (!isInsideRoot(baseReal, rootReal)) {
      return { ok: false, reason: `目标目录 ${baseReal} 超出允许的受管根目录范围，已拒绝清理` }
    }
  }

  const segments = relPath.split('/').filter(Boolean)
  if (segments.length === 0 || segments.some(s => s === '.' || s === '..')) {
    return { ok: false, reason: `非法相对路径：${relPath}` }
  }

  let cur = baseReal
  for (let i = 0; i < segments.length - 1; i++) {
    cur = join(cur, segments[i]!)
    if (!existsSync(cur)) return { ok: true, deleted: false }
    const st = lstatSync(cur)
    if (st.isSymbolicLink() || !st.isDirectory()) {
      return { ok: false, reason: `检测到父目录符号链接或非目录（${cur}），已拒绝定向清理以防越界删除` }
    }
    const segReal = realpathSync(cur)
    if (!isInsideRoot(segReal, baseReal)) {
      return { ok: false, reason: `父目录真实路径越界（${segReal}），已拒绝定向清理` }
    }
  }

  const target = join(cur, segments[segments.length - 1]!)
  if (!existsSync(target)) return { ok: true, deleted: false }
  const targetLstat = lstatSync(target)
  if (targetLstat.isSymbolicLink() || !targetLstat.isFile()) {
    return { ok: false, reason: `目标文件为符号链接或非普通文件（${target}），已拒绝定向清理` }
  }
  const parentReal = realpathSync(dirname(target))
  if (!isInsideRoot(parentReal, baseReal)) {
    return { ok: false, reason: `目标父目录真实路径越界（${parentReal}），已拒绝定向清理` }
  }

  rmSync(target, { force: false })
  return { ok: true, deleted: true }
}
