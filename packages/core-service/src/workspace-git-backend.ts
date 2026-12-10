/**
 * F015 — 快照后端的生产实现：把 `@qiaozhi/orkest-workspace-snapshot` 库包绑到固定工作区与 Orkest 自有对象库
 * （design §3「快照对象库」：`<DSH_HOME>/orkest/workspace-snapshots/<repo_key>/objects`，用户仓库的 `.git` 不多任何文件或 ref）。
 *
 * git 一律经 `ctx.subprocess`（库包的 runner，静默失效清单 #1 的同一口径）；库包的 SnapshotError 映射为后端的失败码。
 */
import { mkdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

import {
  fileDiff, listChanges, locateRepo, readBlob, restorePreview, SnapshotError, subprocessGitRunner, takeSnapshot, treeEntry, writePatch,
} from '@qiaozhi/orkest-workspace-snapshot'
import type { RepoInfo, SnapshotStore, SubprocessLike } from '@qiaozhi/orkest-workspace-snapshot'

import { SnapshotFailure } from './workspace-backend.ts'
import type { BackendLocation, RepoRef, SnapshotBackend, SnapshotFailureCode } from './workspace-backend.ts'

export interface GitSnapshotBackendOptions {
  readonly subprocess: SubprocessLike
  /** 对象库根目录（缺省 {@link defaultSnapshotRoot}）。 */
  readonly snapshotRoot?: string
  /** 每拍完一次快照回调（占用日志计数用，T032）。 */
  readonly onSnapshot?: () => void
}

/** `<DSH_HOME>/orkest/workspace-snapshots`；DSH_HOME 缺省 `~/.dsh`（与上游 `resolveDshHome` 同口径）。 */
export function defaultSnapshotRoot(env: Readonly<Record<string, string | undefined>> = process.env): string {
  const home = env.DSH_HOME?.trim()
  return join(home === undefined || home === '' ? join(homedir(), '.dsh') : home, 'orkest', 'workspace-snapshots')
}

function failureOfLib(error: unknown): never {
  if (error instanceof SnapshotFailure) throw error
  if (error instanceof SnapshotError) {
    const code: SnapshotFailureCode = error.code === 'timeout' || error.code === 'output_too_large' || error.code === 'aborted' ? error.code : 'git_failed'
    throw new SnapshotFailure(code, `${error.code}: ${error.message}`)
  }
  throw new SnapshotFailure('git_failed', error instanceof Error ? error.message : String(error))
}

export function createGitSnapshotBackend(opts: GitSnapshotBackendOptions): SnapshotBackend {
  const runner = subprocessGitRunner(opts.subprocess)
  const root = opts.snapshotRoot ?? defaultSnapshotRoot()
  const repos = new Map<string, RepoInfo>()
  const storeOf = async (repoKey: string): Promise<SnapshotStore> => {
    const objectsDir = join(root, repoKey, 'objects')
    await mkdir(objectsDir, { recursive: true })
    return { objectsDir }
  }
  /**
   * 行里的仓库标识 → 库包的 RepoInfo。按目录分键：同仓库的 worktree `repoKey` 相同，共用一份会拍错目录（#48）。
   * 重启后没有缓存，按行里的目录重新定位；目录现在属于别的仓库就如实报错。
   */
  const infoOf = async (repo: RepoRef): Promise<RepoInfo> => {
    const known = repos.get(repo.workspace)
    if (known?.repoKey === repo.repoKey) return known
    const located = await locateRepo(runner, repo.workspace)
    if (located.ok) repos.set(repo.workspace, located.repo)
    if (!located.ok || located.repo.repoKey !== repo.repoKey) throw new SnapshotFailure('git_failed', `工作区 ${repo.workspace} 已不在仓库 ${repo.repoKey} 内`)
    return located.repo
  }
  const guard = async <T>(work: () => Promise<T>): Promise<T> => {
    try { return await work() } catch (error) { return failureOfLib(error) }
  }
  return {
    async locate(workspace, signal): Promise<BackendLocation> {
      const located = await locateRepo(runner, workspace, signal)
      if (!located.ok) return { ok: false, reason: located.reason, ...(located.detail === undefined ? {} : { detail: located.detail }) }
      repos.set(workspace, located.repo)
      return { ok: true, repo: { repoKey: located.repo.repoKey, workdirRel: located.repo.workdirRel, workspace, root: located.repo.root } }
    },
    snapshot: (repo, o) => guard(async () => {
      const tree = await takeSnapshot(runner, await infoOf(repo), await storeOf(repo.repoKey), o.signal === undefined ? {} : { signal: o.signal })
      opts.onSnapshot?.()
      return tree
    }),
    treeEntry: (repo, tree, path, signal) => guard(async () => treeEntry(runner, await infoOf(repo), await storeOf(repo.repoKey), tree, path, signal)),
    readBlob: (repo, blob, maxBytes, signal) => guard(async () => readBlob(runner, await infoOf(repo), await storeOf(repo.repoKey), blob, maxBytes, signal)),
    listChanges: (repo, before, after, signal) => guard(async () => listChanges(runner, await infoOf(repo), await storeOf(repo.repoKey), before, after, signal === undefined ? {} : { signal })),
    fileDiff: (repo, before, after, path, signal, oldPath) => guard(async () => fileDiff(runner, await infoOf(repo), await storeOf(repo.repoKey), before, after, path, { ...(signal === undefined ? {} : { signal }), ...(oldPath === undefined ? {} : { oldPath }) })),
    writePatch: (repo, before, after, direction, paths, outFile, signal) => guard(async () =>
      writePatch(runner, await infoOf(repo), await storeOf(repo.repoKey), before, after, direction, paths, outFile, signal === undefined ? {} : { signal })),
    restorePreview: (repo, before, after, paths, signal) => guard(async () =>
      restorePreview(runner, await infoOf(repo), await storeOf(repo.repoKey), before, after, paths, signal === undefined ? {} : { signal })),
  }
}
