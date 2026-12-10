/**
 * F018（design §3「规则作用域 `scope_root`」；spec FR-003）—— 项目规则的作用域：工作区所在 git 仓库根，
 * worktree 解析到主 checkout；不在仓库内时为工作区目录。
 *
 * 只读文件系统，不起 `git` 子进程：向上找 `.git`——是目录即仓库根；是文件（worktree / 子模块的 `gitdir: <路径>`）
 * 则读该 gitdir 下的 `commondir` 找到公共 `.git`，其父目录即主 checkout。读不出来一律退回工作区目录，不猜。
 * core-service 启动后首次使用时解析一次并缓存（{@link scopeRootResolver}）。
 */
import { readFile, realpath, stat } from 'node:fs/promises'
import { basename, dirname, isAbsolute, resolve } from 'node:path'

async function isDirectory(path: string): Promise<boolean | undefined> {
  try { return (await stat(path)).isDirectory() } catch { return undefined }
}

/** `.git` 文件（worktree）→ 公共 `.git` 目录；不是 worktree 形状 → undefined。 */
async function commonGitDirOf(dotGitFile: string): Promise<string | undefined> {
  const text = await readFile(dotGitFile, 'utf8').catch(() => '')
  const m = /^gitdir:\s*(.+)$/m.exec(text)
  if (m?.[1] === undefined) return undefined
  const raw = m[1].trim()
  const gitDir = isAbsolute(raw) ? raw : resolve(dirname(dotGitFile), raw)
  const common = (await readFile(resolve(gitDir, 'commondir'), 'utf8').catch(() => '')).trim()
  // 子模块的 gitdir 没有 commondir：它自己就是公共目录，仓库根是 `.git` 文件所在目录。
  return common === '' ? undefined : resolve(gitDir, common)
}

/** 解析工作区的规则作用域（绝对路径）。 */
export async function resolveScopeRoot(workspace: string): Promise<string> {
  const start = await realpath(workspace).catch(() => resolve(workspace))
  for (let dir = start; ; dir = dirname(dir)) {
    const dotGit = resolve(dir, '.git')
    const kind = await isDirectory(dotGit)
    if (kind === true) return dir
    if (kind === false) {
      const common = await commonGitDirOf(dotGit)
      if (common === undefined) return dir
      const real = await realpath(common).catch(() => common)
      return basename(real) === '.git' ? dirname(real) : dir
    }
    if (dirname(dir) === dir) return start
  }
}

/** 惰性解析并按目录缓存（F012：每个项目主目录一个范围根；解析失败不缓存失败结果——resolveScopeRoot 本身不抛）。 */
export function scopeRootResolver(): (workspace: string) => Promise<string> {
  const cached = new Map<string, Promise<string>>()
  return workspace => {
    let root = cached.get(workspace)
    if (root === undefined) { root = resolveScopeRoot(workspace); cached.set(workspace, root) }
    return root
  }
}
