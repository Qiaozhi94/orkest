/**
 * 仓库定位与 `skip_reason`（design §3 `workspace_snapshots.skip_reason`、§7「git ≥ 2.13」）。
 */
import { createHash } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { resolve } from 'node:path'

import { buildGitCommand } from './command.ts'
import { SnapshotError } from './errors.ts'
import { text, type RepoInfo } from './exec.ts'
import type { GitRunner } from './runner.ts'

export type RepoLocation =
  | { ok: true; repo: RepoInfo }
  | { ok: false; reason: 'no_repo' | 'git_unavailable'; detail?: string }

/** `rev-parse --absolute-git-dir` 自 2.13 起才有。 */
const MIN_GIT = [2, 13] as const

/**
 * 定位工作区所在仓库。git 起不来或低于 2.13 → `git_unavailable`；不在仓库里（含裸仓库、属主不受信任）→ `no_repo`。
 * 取消 / 超时照常抛 `SnapshotError`，由调用方记失败。
 */
export async function locateRepo(runner: GitRunner, workspace: string, signal?: AbortSignal): Promise<RepoLocation> {
  const run = (args: readonly string[]) => {
    const cmd = buildGitCommand({ args })
    return runner.run(cmd.args, { cwd: workspace, env: cmd.env, ...(signal === undefined ? {} : { signal }) })
  }
  let version: string
  try {
    const r = await run(['version'])
    if (r.exitCode !== 0) return { ok: false, reason: 'git_unavailable', detail: r.stderr.trim() }
    version = text(r)
  } catch (error) {
    if (error instanceof SnapshotError && (error.code === 'aborted' || error.code === 'timeout')) throw error
    return { ok: false, reason: 'git_unavailable', detail: error instanceof Error ? error.message : String(error) }
  }
  const m = /git version (\d+)\.(\d+)/.exec(version)
  if (m === null) return { ok: false, reason: 'git_unavailable', detail: `unrecognized version: ${version.trim()}` }
  const [major, minor] = [Number(m[1]), Number(m[2])]
  if (major < MIN_GIT[0] || (major === MIN_GIT[0] && minor < MIN_GIT[1])) {
    return { ok: false, reason: 'git_unavailable', detail: `git ${major}.${minor} < ${MIN_GIT.join('.')}` }
  }

  const r = await run(['rev-parse', '--show-toplevel', '--absolute-git-dir', '--git-common-dir', '--git-path', 'objects', '--show-prefix'])
  if (r.exitCode !== 0) return { ok: false, reason: 'no_repo', detail: r.stderr.trim().slice(0, 500) }
  const lines = text(r).split('\n')
  // 五行（前缀可为空行）+ 末尾换行；路径里带换行的仓库认不出来，按不在仓库处理
  if (lines.length !== 6 || lines[0] === '') return { ok: false, reason: 'no_repo', detail: 'unexpected rev-parse output' }
  const [root, gitDir, common, objects, prefix] = lines as [string, string, string, string, string]
  const commonDir = resolve(workspace, common)
  const repoKey = createHash('sha256').update(await realpath(commonDir)).digest('hex').slice(0, 16)
  return {
    ok: true,
    repo: {
      root,
      gitDir,
      commonDir,
      objectsDir: resolve(workspace, objects),
      workdirRel: prefix.replace(/\/+$/, ''),
      repoKey,
    },
  }
}
