/**
 * 两棵快照树之间的变更清单（design §4 `listChangeSets`；解析同上游 `numstat.ts`，另取 raw 记录拿状态与对象 id）。
 *
 * 一次 `diff-tree -r -M -z --raw --numstat`：git 先输出全部 raw 记录、再输出全部 numstat 记录，顺序一致。
 * 用户仓库 gc 后经 alternates 借读的 blob 被清掉时，numstat 读不到内容而失败：退回只读树的 raw（不做重命名探测），
 * 缺对象的文件标 `snapshotIncomplete`，其余文件照常计行数；树本身缺失则整体抛 `snapshot_incomplete`。
 */
import { isMissingObject, SnapshotError } from './errors.ts'
import { git, ok, requireOid, text, type RepoInfo, type SnapshotStore } from './exec.ts'
import { isUnder } from './paths.ts'
import type { GitRunner } from './runner.ts'

/** 视图读单文件差异的缺省上限（design §4 `readFile`：2 MiB）。 */
export const DEFAULT_MAX_FILE_BYTES = 2 * 1024 * 1024

export interface ChangedFile {
  /** 仓库根相对的 POSIX 路径（重命名时为新路径）。 */
  readonly path: string
  readonly oldPath?: string
  readonly status: 'added' | 'modified' | 'deleted' | 'renamed'
  readonly added: number
  readonly deleted: number
  readonly binary?: true
  /** 任一侧超过 `maxFileBytes`：视图不取差异。 */
  readonly oversized?: true
  /** 不在工作区（`workdirRel`）之内：仓库其它目录的改动。 */
  readonly outsideWorkspace?: true
  /** 有一侧对象已不在库里（用户仓库 gc 之后）：行数记 0。 */
  readonly snapshotIncomplete?: true
}

export interface ChangeSummary {
  readonly files: readonly ChangedFile[]
  /** 全部变更文件数（不受 `maxFiles` 截断）。 */
  readonly total: number
  readonly added: number
  readonly deleted: number
}

/** 一条 raw 记录。 */
export interface RawEntry {
  readonly oldMode: string
  readonly newMode: string
  readonly oldOid: string
  readonly newOid: string
  /** 状态字母（`R` / `C` 后的相似度已去掉）。 */
  readonly status: string
  readonly path: string
  readonly oldPath?: string
}

interface Numstat { readonly path: string; readonly added: number; readonly deleted: number; readonly binary: boolean }

/** 解析 `-z` 的 raw（与可选的 numstat）混合输出。 */
export function parseDiffTree(stdout: string): { raw: RawEntry[]; numstat: Numstat[] } {
  const q = stdout.split('\0')
  if (q.at(-1) !== '') throw new SnapshotError('git_failed', 'diff-tree output is not NUL-terminated')
  q.pop()
  const raw: RawEntry[] = []
  const numstat: Numstat[] = []
  for (let i = 0; i < q.length; i++) {
    const token = q[i] as string
    if (token.startsWith(':')) {
      const [oldMode, newMode, oldOid, newOid, status] = token.slice(1).split(' ') as [string, string, string, string, string]
      const letter = (status ?? '').charAt(0)
      if (letter === 'R' || letter === 'C') {
        const oldPath = q[++i]
        const path = q[++i]
        if (oldPath === undefined || path === undefined) throw new SnapshotError('git_failed', 'malformed raw rename record')
        raw.push({ oldMode, newMode, oldOid, newOid, status: letter, path, oldPath })
      } else {
        const path = q[++i]
        if (path === undefined) throw new SnapshotError('git_failed', 'malformed raw record')
        raw.push({ oldMode, newMode, oldOid, newOid, status: letter, path })
      }
      continue
    }
    // numstat：只有前两个 tab 是分隔符；重命名记录的路径为空，后跟旧 / 新两个路径
    const first = token.indexOf('\t')
    const second = first < 0 ? -1 : token.indexOf('\t', first + 1)
    if (second < 0) throw new SnapshotError('git_failed', `malformed numstat record: ${token}`)
    let path = token.slice(second + 1)
    if (path === '') { i += 2; path = q[i] ?? '' }
    const a = token.slice(0, first)
    const binary = a === '-'
    numstat.push({ path, added: binary ? 0 : Number(a), deleted: binary ? 0 : Number(token.slice(first + 1, second)), binary })
  }
  return { raw, numstat }
}

const ZERO_OID = /^0+$/
const GITLINK = '160000'

/** `cat-file --batch-check`：每个对象的大小；缺失的对象不在返回值里、记进 `missing`。 */
export async function objectSizes(
  runner: GitRunner, repo: RepoInfo, store: SnapshotStore, oids: Iterable<string>, signal?: AbortSignal,
): Promise<{ sizes: Map<string, number>; missing: Set<string> }> {
  const unique = [...new Set(oids)]
  const sizes = new Map<string, number>()
  const missing = new Set<string>()
  if (unique.length === 0) return { sizes, missing }
  const r = ok(await git(runner, repo, store, ['cat-file', '--batch-check=%(objectname) %(objectsize)'], {
    stdin: `${unique.join('\n')}\n`, ...(signal === undefined ? {} : { signal }),
  }), 'git cat-file --batch-check')
  for (const line of text(r).split('\n')) {
    const [oid, size] = line.split(' ')
    if (oid === undefined || oid === '' || size === undefined) continue
    if (size === 'missing') missing.add(oid)
    else sizes.set(oid, Number(size))
  }
  return { sizes, missing }
}

/** 参与大小 / 缺失判定的对象：不含全零 id（不存在的一侧）与 gitlink（子模块提交不在本库）。 */
export function blobOidsOf(e: RawEntry): string[] {
  const out: string[] = []
  if (!ZERO_OID.test(e.oldOid) && e.oldMode !== GITLINK) out.push(e.oldOid)
  if (!ZERO_OID.test(e.newOid) && e.newMode !== GITLINK) out.push(e.newOid)
  return out
}

const STATUS: Readonly<Record<string, ChangedFile['status']>> = { A: 'added', D: 'deleted', R: 'renamed' }

/** 两棵快照树之间的变更清单。 */
export async function listChanges(
  runner: GitRunner, repo: RepoInfo, store: SnapshotStore, before: string, after: string,
  opts: { maxFiles?: number; maxFileBytes?: number; signal?: AbortSignal } = {},
): Promise<ChangeSummary> {
  requireOid(before, 'before')
  requireOid(after, 'after')
  if (before === after) return { files: [], total: 0, added: 0, deleted: 0 }
  const sig = opts.signal === undefined ? {} : { signal: opts.signal }
  const r = await git(runner, repo, store, ['diff-tree', '-r', '-M', '-z', '--no-abbrev', '--raw', '--numstat', '--no-ext-diff', '--no-textconv', before, after], sig)
  let raw: RawEntry[]
  let counts: Map<string, Numstat>
  if (r.exitCode !== 0 && !r.truncated && isMissingObject(r.stderr)) {
    // 退回：只读树（树缺失时这里抛 snapshot_incomplete），缺对象的文件单独标记
    raw = parseDiffTree(text(ok(await git(runner, repo, store, ['diff-tree', '-r', '-z', '--no-abbrev', '--raw', before, after], sig), 'git diff-tree'))).raw
    const { missing } = await objectSizes(runner, repo, store, raw.flatMap(blobOidsOf), opts.signal)
    const readable = raw.filter(e => !blobOidsOf(e).some(o => missing.has(o)))
    counts = new Map()
    if (readable.length > 0) {
      const n = ok(await git(runner, repo, store, ['diff-tree', '-r', '-z', '--numstat', '--no-ext-diff', '--no-textconv', before, after], { ...sig, paths: readable.map(e => e.path) }), 'git diff-tree --numstat')
      for (const s of parseDiffTree(text(n)).numstat) counts.set(s.path, s)
    }
  } else {
    const parsed = parseDiffTree(text(ok(r, 'git diff-tree')))
    raw = parsed.raw
    if (parsed.numstat.length !== raw.length) throw new SnapshotError('git_failed', 'diff-tree raw / numstat records do not pair up')
    counts = new Map(raw.map((e, i) => [e.path, parsed.numstat[i] as Numstat]))
  }
  const { sizes, missing } = await objectSizes(runner, repo, store, raw.flatMap(blobOidsOf), opts.signal)
  const max = opts.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES
  const files = raw.map((e): ChangedFile => {
    const oids = blobOidsOf(e)
    const incomplete = oids.some(o => missing.has(o))
    const n = incomplete ? undefined : counts.get(e.path)
    const oversized = oids.some(o => (sizes.get(o) ?? 0) > max)
    const inside = isUnder(repo.workdirRel, e.path) || (e.oldPath !== undefined && isUnder(repo.workdirRel, e.oldPath))
    return {
      path: e.path,
      ...(e.oldPath === undefined ? {} : { oldPath: e.oldPath }),
      status: STATUS[e.status] ?? 'modified',
      added: n?.added ?? 0,
      deleted: n?.deleted ?? 0,
      ...(n?.binary === true ? { binary: true as const } : {}),
      ...(oversized ? { oversized: true as const } : {}),
      ...(inside ? {} : { outsideWorkspace: true as const }),
      ...(incomplete ? { snapshotIncomplete: true as const } : {}),
    }
  })
  return {
    files: opts.maxFiles === undefined ? files : files.slice(0, opts.maxFiles),
    total: files.length,
    added: files.reduce((s, f) => s + f.added, 0),
    deleted: files.reduce((s, f) => s + f.deleted, 0),
  }
}
