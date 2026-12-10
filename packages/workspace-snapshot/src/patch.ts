/**
 * 正向 / 反向补丁与恢复预览（design §4 `patch` / `restorePreview`，FR-003）。
 *
 * 补丁：`diff-tree -r -p --binary -M`（可被 `git apply` 接受），流式写调用方给的文件；超过上限（缺省 64 MiB，DQ-002：
 * 一个 50 MiB 二进制的反向补丁即 67.6 MB）终止 git、删掉半截文件，返回 `patch_too_large` 与最大的几个文件，让用户按文件导出。
 * 恢复预览：以前快照树为种子建临时 index，只 `add` **选中的路径**再 `write-tree`——写进私有对象库的只有这些文件的对象；
 * 不写工作区。
 */
import { rm, stat } from 'node:fs/promises'

import { blobOidsOf, objectSizes, parseDiffTree, type RawEntry } from './changes.ts'
import { fileDiff, lsEntry, type FileDiff } from './diff.ts'
import { SnapshotError } from './errors.ts'
import { git, ok, requireOid, text, type RepoInfo, type SnapshotStore } from './exec.ts'
import { requirePath } from './paths.ts'
import type { GitRunner } from './runner.ts'
import { takeSnapshot } from './snapshot.ts'

/** 补丁的缺省上限（design §4）。 */
export const PATCH_MAX_BYTES = 64 * 1024 * 1024
/** `patch_too_large` 时列出的文件数。 */
const LARGEST_LIMIT = 5

export type PatchResult =
  | { ok: true; bytes: number }
  | { ok: false; code: 'patch_too_large'; largest: readonly { path: string; bytes: number }[] }

/**
 * 把两棵树之间的补丁写进 `outFile`。`forward` 把前快照变成后快照，`reverse` 反之。`paths` 限定文件（重命名的任一侧
 * 被选中时两侧一起带上，否则补丁里成了一删一增）；给空数组时写出空补丁。
 */
export async function writePatch(
  runner: GitRunner, repo: RepoInfo, store: SnapshotStore, before: string, after: string,
  direction: 'forward' | 'reverse', paths: readonly string[] | undefined, outFile: string,
  opts: { maxBytes?: number; signal?: AbortSignal } = {},
): Promise<PatchResult> {
  requireOid(before, 'before')
  requireOid(after, 'after')
  const selected = paths?.map(requirePath)
  const sig = opts.signal === undefined ? {} : { signal: opts.signal }
  let raw: RawEntry[] | undefined
  let pathspec: string[] | undefined
  if (selected !== undefined) {
    raw = await rawChanges(runner, repo, store, before, after, opts.signal)
    const set = new Set(selected)
    for (const e of raw) {
      if (e.oldPath === undefined) continue
      if (set.has(e.path)) set.add(e.oldPath)
      else if (set.has(e.oldPath)) set.add(e.path)
    }
    pathspec = [...set]
  }
  const [a, b] = direction === 'forward' ? [before, after] : [after, before]
  const args = ['diff-tree', '-r', '-p', '--binary', '-M', '--no-color', '--no-ext-diff', '--no-textconv', a, b]
  let r
  try {
    // 空的路径集合不能交给 git：`--` 后没有路径即整个仓库
    r = pathspec !== undefined && pathspec.length === 0
      ? await git(runner, repo, store, ['diff-tree', '-r', a, a], { ...sig, stdoutFile: outFile })
      : await git(runner, repo, store, args, { ...sig, stdoutFile: outFile, maxStdoutBytes: opts.maxBytes ?? PATCH_MAX_BYTES, ...(pathspec === undefined ? {} : { paths: pathspec }) })
    if (!r.truncated) ok(r, 'git diff-tree -p')
  } catch (error) {
    // 任何失败（非零退出、取消、超时、起不来）都不留半截文件（F015-CODE-019）
    await rm(outFile, { force: true })
    throw error
  }
  if (r.truncated) {
    await rm(outFile, { force: true })
    raw ??= await rawChanges(runner, repo, store, before, after, opts.signal)
    const scope = pathspec === undefined ? undefined : new Set(pathspec)
    return { ok: false, code: 'patch_too_large', largest: await largest(runner, repo, store, raw.filter(e => scope === undefined || scope.has(e.path)), opts.signal) }
  }
  return { ok: true, bytes: (await stat(outFile)).size }
}

async function rawChanges(runner: GitRunner, repo: RepoInfo, store: SnapshotStore, before: string, after: string, signal?: AbortSignal): Promise<RawEntry[]> {
  const r = await git(runner, repo, store, ['diff-tree', '-r', '-M', '-z', '--no-abbrev', '--raw', before, after], signal === undefined ? {} : { signal })
  return parseDiffTree(text(ok(r, 'git diff-tree --raw'))).raw
}

/** 按两侧较大的对象大小估计每个文件在补丁里的分量，取最大的几个。 */
async function largest(runner: GitRunner, repo: RepoInfo, store: SnapshotStore, raw: readonly RawEntry[], signal?: AbortSignal): Promise<{ path: string; bytes: number }[]> {
  const { sizes } = await objectSizes(runner, repo, store, raw.flatMap(blobOidsOf), signal)
  return raw
    .map(e => ({ path: e.path, bytes: Math.max(0, ...blobOidsOf(e).map(o => sizes.get(o) ?? 0)) }))
    .sort((x, y) => y.bytes - x.bytes || (x.path < y.path ? -1 : 1))
    .slice(0, LARGEST_LIMIT)
}

export interface RestorePreviewFile {
  readonly path: string
  /** 当前工作区内容 → 前快照内容（即恢复会做的改动）。 */
  readonly diff: FileDiff
  /** 后快照之后该路径又被改过（含被删、被新建）；对象已缺失无从比较时按 true 报，宁可多提醒。 */
  readonly modifiedSinceAfter: boolean
}

/** 恢复预览：选中路径的当前内容经临时树取得，逐文件给出恢复差异与「后快照之后又改过」标记。 */
export async function restorePreview(
  runner: GitRunner, repo: RepoInfo, store: SnapshotStore, before: string, after: string, paths: readonly string[],
  opts: { signal?: AbortSignal; maxFileBytes?: number } = {},
): Promise<readonly RestorePreviewFile[]> {
  requireOid(before, 'before')
  requireOid(after, 'after')
  const selected = [...new Set(paths.map(requirePath))]
  if (selected.length === 0) return []
  const { tree: current } = await takeSnapshot(runner, repo, store, { seedTree: before, paths: selected, ...(opts.signal === undefined ? {} : { signal: opts.signal }) })
  const out: RestorePreviewFile[] = []
  for (const path of selected) {
    const diff = await fileDiff(runner, repo, store, current, before, path, {
      ...(opts.signal === undefined ? {} : { signal: opts.signal }),
      ...(opts.maxFileBytes === undefined ? {} : { maxFileBytes: opts.maxFileBytes }),
    })
    out.push({ path, diff, modifiedSinceAfter: await changedSince(runner, repo, store, after, current, path, opts.signal) })
  }
  return out
}

async function changedSince(runner: GitRunner, repo: RepoInfo, store: SnapshotStore, after: string, current: string, path: string, signal?: AbortSignal): Promise<boolean> {
  try {
    const [a, c] = [await lsEntry(runner, repo, store, after, path, signal), await lsEntry(runner, repo, store, current, path, signal)]
    return a?.mode !== c?.mode || a?.oid !== c?.oid
  } catch (error) {
    if (error instanceof SnapshotError && error.code === 'snapshot_incomplete') return true
    throw error
  }
}
