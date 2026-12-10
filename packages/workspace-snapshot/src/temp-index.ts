/**
 * 临时 index 与 filter 驱动（快照与只读读取共用，design §4「git 调用的统一约束」；F042 design §5 把 `filterDrivers` 移到这里并导出）。
 *
 * - `filterDrivers`：仓库 / 全局 / 系统配置里的 filter 驱动名，交给 `git()` 的 `drivers` 逐个清空 clean / process（#30）。
 * - `seedFromRepoIndex`：以仓库 index 为种子**连同 mtime 一起**复制到临时 index。
 * - `clearAssumeUnchanged`：只在临时 index 上清 assume-unchanged 位。
 */
import { copyFile, stat, utimes } from 'node:fs/promises'

import { FILTER_DRIVER_QUERY, parseFilterDrivers } from './command.ts'
import { git, ok, text, type RepoInfo, type SnapshotStore } from './exec.ts'
import type { GitRunner } from './runner.ts'

/** 已配置的 filter 驱动（仓库 / 全局 / 系统配置；没有时 git 以 1 退出）。 */
export async function filterDrivers(runner: GitRunner, repo: RepoInfo, store: SnapshotStore, signal?: AbortSignal): Promise<string[]> {
  const r = await git(runner, repo, store, FILTER_DRIVER_QUERY, signal === undefined ? {} : { signal })
  if (r.exitCode === 1 && r.stdout.byteLength === 0) return []
  return parseFilterDrivers(text(ok(r, 'git config --get-regexp filter')))
}

/**
 * 以仓库 index 为种子，**连同 mtime 一起**复制。git 的 racy 判定拿条目 mtime 与 index 文件自己的 mtime 比：副本
 * mtime 若是「现在」，与上次 `git add` 同一秒内改过、大小不变的文件会被当成未变而漏进快照（偏离上游：上游直接
 * copyFile，有同样的漏洞）。刚 `git init` 的仓库还没有 index：从空 index 开始。
 */
export async function seedFromRepoIndex(source: string, index: string): Promise<void> {
  try {
    const st = await stat(source)
    await copyFile(source, index)
    await utimes(index, st.atime, st.mtime)
  } catch (error) {
    if ((error as { code?: unknown }).code !== 'ENOENT') throw error
  }
}

/**
 * 清掉临时 index 里的 assume-unchanged 位（F015-CODE-003）。临时 index 是用户 index 的逐字节副本，`add --all` 信任
 * 这个位：带位的文件被改、被删都看不见，后快照树里留着旧 blob，交付件以改动前的内容登记。只改临时 index（`exec` 的
 * `GIT_INDEX_FILE`），用户 index 不动；没有带位的条目时不多写一次 index。`ls-files -v` 的标记字母小写即带位；路径经
 * stdin 按 NUL 分隔交给 `update-index`（不进命令行）。stdout 按 UTF-8 解码：非 UTF-8 文件名带位时 `update-index`
 * 找不到它而失败，快照整体 fail closed，不拍一份看不见改动的树。
 *
 * 已知限制：skip-worktree 位（稀疏检出）照原样保留——清掉它会把稀疏区外、盘上本来就没有的文件当成删除。带
 * skip-worktree 位的文件被成员在盘上改动时，快照看不见这次改动（design 已知限制）。
 */
export async function clearAssumeUnchanged(
  exec: (args: readonly string[], extra?: { stdin?: string }) => ReturnType<typeof git>,
): Promise<void> {
  const flagged: string[] = []
  for (const record of text(ok(await exec(['ls-files', '-v', '-z']), 'git ls-files -v')).split('\0')) {
    if (/^[a-z] /.test(record)) flagged.push(record.slice(2))
  }
  if (flagged.length === 0) return
  ok(await exec(['update-index', '-z', '--no-assume-unchanged', '--stdin'], { stdin: `${flagged.join('\0')}\0` }), 'git update-index --no-assume-unchanged')
}
