/**
 * 逐文件差异、树条目与对象读取（design §4 `diff` / `readFile`）。
 *
 * hunk 形状同上游 `WorkspaceDiffHunk`：`{ oldStart, oldLines, newStart, newLines, lines }`，`lines` 每行带 `+` / `-` / 空格
 * 前缀、三行上下文——直接取 git 的统一 diff（`git diff -U3 <旧 blob> <新 blob>`），不再自己求差，所以 `coarse` 恒为 false。`\ No newline at end of file` 标记行不进 `lines`（客户端按前缀累加行号）。对象已不在库里（用户仓库
 * gc 之后）时给 `snapshot_incomplete`，不抛错。
 */
import { DEFAULT_MAX_FILE_BYTES } from './changes.ts'
import { isMissingObject, SnapshotError } from './errors.ts'
import { emptyTreeOf, git, ok, requireOid, text, type RepoInfo, type SnapshotStore } from './exec.ts'
import { requirePath } from './paths.ts'
import type { GitRunner } from './runner.ts'

export interface WorkspaceDiffHunk {
  readonly oldStart: number
  readonly oldLines: number
  readonly newStart: number
  readonly newLines: number
  readonly lines: readonly string[]
}

export type FileDiff =
  | { kind: 'text'; hunks: readonly WorkspaceDiffHunk[]; coarse: boolean }
  | { kind: 'binary' }
  | { kind: 'oversized' }
  | { kind: 'snapshot_incomplete' }

export interface TreeEntry {
  /** `100644` / `100755` / `120000`（符号链接）。 */
  readonly mode: string
  readonly blob: string
  readonly size: number
}

const DIFF_FLAGS = ['--no-color', '--no-ext-diff', '--no-textconv', '-U3'] as const

export interface LsEntry { readonly mode: string; readonly type: string; readonly oid: string; readonly size: number | undefined }

/** 树里某个字面路径的条目（`ls-tree -l`）；缺失的 blob 大小为 undefined。树本身缺失抛 `snapshot_incomplete`。 */
export async function lsEntry(runner: GitRunner, repo: RepoInfo, store: SnapshotStore, tree: string, path: string, signal?: AbortSignal): Promise<LsEntry | undefined> {
  const r = ok(await git(runner, repo, store, ['ls-tree', '-z', '-l', '--full-tree', tree], { paths: [path], ...(signal === undefined ? {} : { signal }) }), 'git ls-tree')
  for (const record of text(r).split('\0')) {
    const m = /^(\d+) (\S+) ([0-9a-f]+) +(\S+)\t(.*)$/s.exec(record)
    if (m === null || m[5] !== path) continue
    const size = /^\d+$/.test(m[4] as string) ? Number(m[4]) : undefined
    return { mode: m[1] as string, type: m[2] as string, oid: m[3] as string, size }
  }
  return undefined
}

/** 树中该路径的 blob 条目（普通文件 / 可执行 / 符号链接）；目录、子模块、不存在为 undefined。 */
export async function treeEntry(runner: GitRunner, repo: RepoInfo, store: SnapshotStore, tree: string, path: string, signal?: AbortSignal): Promise<TreeEntry | undefined> {
  const e = await lsEntry(runner, repo, store, requireOid(tree, 'tree'), requirePath(path), signal)
  if (e === undefined || e.type !== 'blob') return undefined
  if (e.size === undefined) throw new SnapshotError('snapshot_incomplete', `blob ${e.oid} at ${path} is missing from the object store`)
  return { mode: e.mode, blob: e.oid, size: e.size }
}

/**
 * 读一个 blob 的原始字节。超过 `maxBytes` 抛 `output_too_large`（先查大小，不读内容）；对象已不在库里抛
 * `SnapshotError('snapshot_incomplete')`；不是 blob 抛 `git_failed`。
 */
export async function readBlob(runner: GitRunner, repo: RepoInfo, store: SnapshotStore, blob: string, maxBytes: number, signal?: AbortSignal): Promise<Uint8Array> {
  requireOid(blob, 'blob')
  const sig = signal === undefined ? {} : { signal }
  const check = text(ok(await git(runner, repo, store, ['cat-file', '--batch-check=%(objectname) %(objecttype) %(objectsize)'], { stdin: `${blob}\n`, ...sig }), 'git cat-file --batch-check')).trim()
  const [, type, size] = check.split(' ')
  if (type === 'missing') throw new SnapshotError('snapshot_incomplete', `blob ${blob} is missing from the object store`)
  if (type !== 'blob') throw new SnapshotError('git_failed', `${blob} is a ${String(type)}, not a blob`)
  if (Number(size) > maxBytes) throw new SnapshotError('output_too_large', `blob ${blob} is ${String(size)} bytes > ${maxBytes}`)
  return ok(await git(runner, repo, store, ['cat-file', 'blob', blob], { maxStdoutBytes: maxBytes, ...sig }), 'git cat-file blob').stdout
}

/**
 * 一个文件在两棵树之间的差异。`before` 缺省为空树（整文件新增）。`oldPath` 给出重命名前的路径时，以旧路径的内容为基线。
 * 任一侧超过 `maxFileBytes`（缺省 2 MiB）→ `oversized`；git 判二进制 → `binary`。
 *
 * 只比该路径**自己的条目**：两侧各取 `ls-tree` 解析出的 blob id 直接取差，子模块按 `Subproject commit <id>` 一行文本比，一侧不存在或是目录就与
 * 空 blob 比（F015-CODE-005）。不用树加 pathspec 取差——字面 pathspec `d` 也匹配 `d/` 下的一切，文件换成同名目录时
 * 目录下文件的 hunk 会混进来，且绕过只看 `d` 自己条目的超限判定。代价：blob 对 blob 取差不带路径，`.gitattributes`
 * 的 `-diff` / `binary` 不参与二进制判定，只按内容（NUL 字节）判。
 */
export async function fileDiff(
  runner: GitRunner, repo: RepoInfo, store: SnapshotStore, before: string | undefined, after: string, path: string,
  opts: { maxFileBytes?: number; signal?: AbortSignal; oldPath?: string } = {},
): Promise<FileDiff> {
  const p = requirePath(path)
  const op = opts.oldPath === undefined ? p : requirePath(opts.oldPath)
  const afterTree = requireOid(after, 'after')
  const beforeTree = before === undefined ? emptyTreeOf(afterTree) : requireOid(before, 'before')
  const sig = opts.signal === undefined ? {} : { signal: opts.signal }
  let oldE: LsEntry | undefined
  let newE: LsEntry | undefined
  try {
    oldE = await lsEntry(runner, repo, store, beforeTree, op, opts.signal)
    newE = await lsEntry(runner, repo, store, afterTree, p, opts.signal)
  } catch (error) {
    if (error instanceof SnapshotError && error.code === 'snapshot_incomplete') return { kind: 'snapshot_incomplete' }
    throw error
  }
  const oldBlob = oldE?.type === 'blob' ? oldE : undefined
  const newBlob = newE?.type === 'blob' ? newE : undefined
  const blobs = [oldBlob, newBlob].filter((e): e is LsEntry => e !== undefined)
  if (blobs.some(e => e.size === undefined)) return { kind: 'snapshot_incomplete' }
  const max = opts.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES
  if (blobs.some(e => (e.size as number) > max)) return { kind: 'oversized' }
  if (sameEntry(oldE, newE)) return { kind: 'text', hunks: [], coarse: false }
  const oldOid = await sideOid(runner, repo, store, oldE, opts.signal)
  const newOid = await sideOid(runner, repo, store, newE, opts.signal)
  const r = await git(runner, repo, store, ['diff', ...DIFF_FLAGS, oldOid, newOid], sig)
  if (r.exitCode !== 0 && !r.truncated && isMissingObject(r.stderr)) return { kind: 'snapshot_incomplete' }
  return parseUnifiedDiff(text(ok(r, 'git diff')))
}

/** 两侧条目同类型、同 id（或都不存在 / 都不是可比内容）才算没变。 */
function sameEntry(a: LsEntry | undefined, b: LsEntry | undefined): boolean {
  const key = (e: LsEntry | undefined): string => (e === undefined || (e.type !== 'blob' && e.type !== 'commit') ? '' : `${e.type}:${e.oid}`)
  return key(a) === key(b)
}

/**
 * 一侧参与取差的 blob id：blob 用自己；子模块（gitlink，`commit`）用 `Subproject commit <id>` 一行文本（与 git 对子模块的
 * 差异呈现同形，F015-CODE-022）；不存在 / 目录用空 blob。合成的文本写进私有对象目录（不写仓库）。
 */
async function sideOid(runner: GitRunner, repo: RepoInfo, store: SnapshotStore, e: LsEntry | undefined, signal?: AbortSignal): Promise<string> {
  if (e?.type === 'blob') return requireOid(e.oid, 'blob')
  return hashText(runner, repo, store, e?.type === 'commit' ? `Subproject commit ${requireOid(e.oid, 'gitlink')}\n` : '', signal)
}

/**
 * 一段文本的 blob id（与仓库同一哈希算法），并确保它在对象库里（空文本即空 blob，较老的 git 不内置）：写进私有对象目录（不写仓库）。
 * stdin 不带 `--path`，不经过滤器。
 */
async function hashText(runner: GitRunner, repo: RepoInfo, store: SnapshotStore, content: string, signal?: AbortSignal): Promise<string> {
  const r = ok(await git(runner, repo, store, ['hash-object', '-w', '--stdin'], { stdin: content, ...(signal === undefined ? {} : { signal }) }), 'git hash-object')
  return requireOid(text(r).trim(), 'git hash-object')
}

/** 解析统一 diff：按 hunk 头的行数逐行消费（不靠行首猜边界）；出现 `Binary files … differ` 即二进制。 */
export function parseUnifiedDiff(out: string): FileDiff {
  const lines = out.split('\n')
  if (lines.at(-1) === '') lines.pop()
  const hunks: WorkspaceDiffHunk[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i] as string
    const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line)
    i++
    if (m === null) {
      if (/^Binary files .* differ$/.test(line) || line === 'GIT binary patch') return { kind: 'binary' }
      continue
    }
    const hunk = {
      oldStart: Number(m[1]), oldLines: m[2] === undefined ? 1 : Number(m[2]),
      newStart: Number(m[3]), newLines: m[4] === undefined ? 1 : Number(m[4]),
    }
    const body: string[] = []
    let oldLeft = hunk.oldLines
    let newLeft = hunk.newLines
    while ((oldLeft > 0 || newLeft > 0) && i < lines.length) {
      const l = lines[i] as string
      i++
      if (l.startsWith('\\')) continue
      const c = l.charAt(0)
      if (c === '+') newLeft--
      else if (c === '-') oldLeft--
      else { oldLeft--; newLeft-- }
      // `diff.suppressBlankEmpty` 会把空的上下文行写成空串：补回空格前缀
      body.push(c === '' ? ' ' : l)
    }
    hunks.push({ ...hunk, lines: body })
  }
  return { kind: 'text', hunks, coarse: false }
}
