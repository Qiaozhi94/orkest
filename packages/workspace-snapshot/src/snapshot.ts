/**
 * 工作区快照（design §1、§3「快照对象库」、§4；配方逐项对齐上游 `workspace-changes` 的 `snapshotTree`）。
 *
 * 临时 index（以仓库 index 或给定树为种子）+ `add --all --ignore-errors`（在仓库根，覆盖整个仓库）+ `write-tree`；
 * `GIT_OBJECT_DIRECTORY` 指向持久的私有对象目录，`GIT_ALTERNATE_OBJECT_DIRECTORIES` 借读仓库对象——仓库已有的对象
 * 不再写，新对象只落私有目录，用户的 index、对象库、refs 都不动。与上游的差别：私有目录持久复用（被杀的快照写下的
 * 对象留着，下次更快），另加三项命令级覆盖（`command.ts`）。临时 index 放系统临时目录，用完即删。
 */
import { lstat, mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative, isAbsolute } from 'node:path'

import { clearAssumeUnchanged, filterDrivers, seedFromRepoIndex } from './temp-index.ts'
import { SnapshotError } from './errors.ts'
import { git, ok, requireOid, text, type RepoInfo, type SnapshotStore } from './exec.ts'
import { requirePath } from './paths.ts'
import type { GitRunner } from './runner.ts'

export interface SnapshotOptions {
  signal?: AbortSignal
  /** 只把这些字面路径加进临时 index（恢复预览用）；缺省为整个仓库。 */
  paths?: readonly string[]
  /** 以这棵树（而不是仓库 index）为临时 index 的种子。 */
  seedTree?: string
}

/** 拍一次快照，返回写进私有对象目录（或仓库已有）的树 id。 */
export async function takeSnapshot(runner: GitRunner, repo: RepoInfo, store: SnapshotStore, opts: SnapshotOptions): Promise<{ tree: string }> {
  const { signal } = opts
  const paths = opts.paths === undefined ? undefined : opts.paths.map(requirePath)
  const seedTree = opts.seedTree === undefined ? undefined : requireOid(opts.seedTree, 'seedTree')
  await mkdir(store.objectsDir, { recursive: true })
  const drivers = await filterDrivers(runner, repo, store, signal)
  const scratch = await mkdtemp(join(tmpdir(), 'orkest-snapshot-'))
  try {
    if (paths === undefined) {
      // 整仓 add 会把落在工作树里、又没被忽略的私有目录 / 临时目录一起收进快照：直接拒绝，不拍一份自我包含的树
      for (const dir of [store.objectsDir, scratch]) await refuseUnignoredInside(runner, repo, store, dir, signal)
    }
    const index = join(scratch, 'index')
    const exec = (args: readonly string[], extra: { paths?: readonly string[]; stdin?: string } = {}) =>
      git(runner, repo, store, args, { indexFile: index, drivers, ...extra, ...(signal === undefined ? {} : { signal }) })
    if (seedTree !== undefined) {
      ok(await exec(['read-tree', seedTree]), 'git read-tree')
    } else {
      await seedFromRepoIndex(join(repo.gitDir, 'index'), index)
      await clearAssumeUnchanged(exec)
    }
    let added
    if (paths === undefined) {
      added = await exec(['add', '--all', '--ignore-errors'])
    } else {
      const present = await addablePaths(paths, repo, (args, p) => exec(args, { paths: p }))
      added = present.length === 0 ? undefined : await exec(['add', '--all', '--ignore-errors'], { paths: present })
    }
    // `--ignore-errors` 跳过不可读文件并以退出码 1 报告，index 仍完整（同上游）
    if (added !== undefined && added.exitCode !== 1) ok(added, 'git add')
    const tree = text(ok(await exec(['write-tree']), 'git write-tree')).trim()
    return { tree: requireOid(tree, 'git write-tree') }
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}

async function refuseUnignoredInside(runner: GitRunner, repo: RepoInfo, store: SnapshotStore, dir: string, signal?: AbortSignal): Promise<void> {
  const rel = relative(repo.root, await realpath(dir).catch(() => dir))
  if (rel.startsWith('..') || isAbsolute(rel)) return
  if (rel === '') throw new SnapshotError('git_failed', `snapshot scratch directory ${dir} is the work tree root`)
  const r = await git(runner, repo, store, ['check-ignore', '-q'], { paths: [`${rel.split('\\').join('/')}/`], ...(signal === undefined ? {} : { signal }) })
  if (r.exitCode === 0) return
  throw new SnapshotError('git_failed', `snapshot scratch directory ${dir} lies inside the work tree and is not ignored`)
}

/**
 * 选中路径里能交给 `add` 的那些：盘上存在（含符号链接）或在种子 index 里（盘上已删 → 暂存删除）。
 * 两边都没有的路径交给 `add` 会以「pathspec 没匹配」整体失败，它在快照里本来就不存在，跳过即可。
 */
async function addablePaths(
  paths: readonly string[], repo: RepoInfo,
  exec: (args: readonly string[], paths: readonly string[]) => ReturnType<typeof git>,
): Promise<string[]> {
  const indexed = new Set(text(ok(await exec(['ls-files', '-z', '--cached'], paths), 'git ls-files')).split('\0'))
  const out: string[] = []
  for (const p of paths) {
    const onDisk = await lstat(join(repo.root, p)).then(() => true, () => false)
    if (onDisk || indexed.has(p)) out.push(p)
  }
  return out
}
