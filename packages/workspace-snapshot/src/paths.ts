/**
 * 路径规范化（design §4「路径白名单」、§7）：浏览器与成员给的路径先过这里，过不了的从不进 git 命令行。
 * 记录内路径一律 POSIX 相对路径（相对仓库根）。
 */
import { posix } from 'node:path'

import { SnapshotError } from './errors.ts'

/**
 * 规范化一个相对路径：拒空、含 NUL、绝对路径（POSIX `/`、Windows 盘符与 UNC）、规范化后逃出根（`..`）；
 * 合并重复分隔符、去掉 `.` 段与结尾的 `/`。以 `-` 或 `:` 开头的路径照常接纳——调用处一律放在 `--` 之后且
 * `GIT_LITERAL_PATHSPECS=1`，不会被当作选项或 pathspec magic。
 */
export function normalizeRelPath(input: string): { ok: true; path: string } | { ok: false; reason: 'invalid_path' } {
  const invalid = { ok: false, reason: 'invalid_path' } as const
  if (input === '' || input.includes('\0')) return invalid
  if (input.startsWith('/') || input.startsWith('\\') || /^[A-Za-z]:/.test(input)) return invalid
  const normalized = posix.normalize(input).replace(/\/+$/, '')
  if (normalized === '' || normalized === '.' || normalized === '..' || normalized.startsWith('../')) return invalid
  return { ok: true, path: normalized.startsWith('./') ? normalized.slice(2) : normalized }
}

/** `path` 是否在 `dir`（仓库根相对的 POSIX 目录，`''` 为根）之内。 */
export function isUnder(dir: string, path: string): boolean {
  return dir === '' || path === dir || path.startsWith(`${dir}/`)
}

/** 规范化，过不了即抛 `SnapshotError('invalid_path')`——非法路径从不进 git 命令行。 */
export function requirePath(input: string): string {
  const n = normalizeRelPath(input)
  if (!n.ok) throw new SnapshotError('invalid_path', `invalid path: ${JSON.stringify(input)}`)
  return n.path
}
