/**
 * F042（`FR-006` / `NFR-004`；design §5「git 只读读取」）—— 工作树相对 `HEAD` 的只读状态与单文件差异。
 *
 * 与拍快照同一套约束（#30）：每条命令经 `git()`（`ctx.subprocess`、固定环境最后合并、命令级覆盖），传同一个
 * `SnapshotStore`（私有对象目录作 `GIT_OBJECT_DIRECTORY`、仓库对象作 alternates——不预期写对象也照传），并传 `drivers`
 * 清空每个 filter 驱动的 clean / process：`git status` 遇到 stat 变脏（如同字节数改写）的已跟踪文件、`git diff HEAD`
 * 遇到有改动的已跟踪文件都会重新哈希工作区内容而跑 clean 过滤器，不清空则 git-lfs 一类过滤器往 `.git/lfs` 写对象。
 * 临时 index 从仓库 index 复制（连 mtime）并清 assume-unchanged 位，仓库 index 不动；`GIT_OPTIONAL_LOCKS=0`。
 * **不跑 `add` / `write-tree`、不写对象**。
 *
 * 与 design §5 列出的命令相比多带一项 `--ignore-submodules=dirty`：不进子模块工作树跑 `git status`（子模块自己的
 * filter 配置不在本仓库的 `drivers` 里，会被运行）；子模块记录的提交变化照常显示。`diff` 另带 `--no-color`
 * （用户配置 `color.ui=always` 时输出带转义序列、解析失败）。
 */
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { parseUnifiedDiff, type FileDiff, type WorkspaceDiffHunk } from './diff.ts'
import { git, ok, text, type RepoInfo, type SnapshotStore } from './exec.ts'
import { requirePath } from './paths.ts'
import type { GitRunner } from './runner.ts'
import { clearAssumeUnchanged, filterDrivers, seedFromRepoIndex } from './temp-index.ts'

export type WorktreeChangeKind = 'added' | 'modified' | 'deleted' | 'untracked'

export interface WorktreeChange {
  /** 仓库根相对的 POSIX 路径。 */
  readonly path: string
  readonly kind: WorktreeChangeKind
}

export interface WorktreeStatus {
  /** 当前分支名；分离 HEAD 为 null。 */
  readonly branch: string | null
  /** `HEAD` 还没有提交。 */
  readonly unborn: boolean
  /** 相对 `HEAD`（已暂存 + 未暂存合并看）与未跟踪的改动；`--no-renames`，重命名是一删一增。 */
  readonly entries: readonly WorktreeChange[]
}

export interface StatusOptions {
  /** 仓库根相对的目录（项目根的 `workdirRel`）；`''` 或 `'.'` 为整个仓库。 */
  readonly pathspec: string
  readonly signal?: AbortSignal
}

export interface WorktreeDiffOptions {
  /** 仓库根相对的文件路径（过不了 `normalizeRelPath` 的不进命令行）。 */
  readonly path: string
  readonly signal?: AbortSignal
  /** diff 输出字节上限（缺省 2 MiB），超过抛 `SnapshotError('output_too_large')`。 */
  readonly maxBytes?: number
}

const STATUS_ARGS = ['status', '--porcelain=v2', '-z', '--untracked-files=all', '--no-renames', '--ignore-submodules=dirty'] as const
const DIFF_ARGS = ['diff', 'HEAD', '--no-color', '--no-ext-diff', '--no-textconv', '--unified=0', '--ignore-submodules=dirty'] as const
const DEFAULT_MAX_DIFF_BYTES = 2 * 1024 * 1024

type Exec = (args: readonly string[], extra?: { paths?: readonly string[]; stdin?: string; maxStdoutBytes?: number }) => ReturnType<typeof git>

/** 在只读的临时 index 上跑 `run`：私有对象目录（缺失则建）、filter 驱动覆盖、仓库 index 的副本（连 mtime、清 assume-unchanged）。 */
async function withReadOnlyIndex<T>(runner: GitRunner, repo: RepoInfo, store: SnapshotStore, signal: AbortSignal | undefined, run: (exec: Exec) => Promise<T>): Promise<T> {
  await mkdir(store.objectsDir, { recursive: true })
  const sig = signal === undefined ? {} : { signal }
  const scratch = await mkdtemp(join(tmpdir(), 'orkest-worktree-'))
  try {
    const index = join(scratch, 'index')
    const drivers = await filterDrivers(runner, repo, store, signal)
    const exec: Exec = (args, extra = {}) => git(runner, repo, store, args, { indexFile: index, drivers, ...extra, ...sig })
    await seedFromRepoIndex(join(repo.gitDir, 'index'), index)
    await clearAssumeUnchanged(exec)
    return await run(exec)
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}

/** 工作树状态（分支、是否尚无提交、改动列表）。只读：不写仓库 index、不写对象。 */
export async function statusOf(runner: GitRunner, repo: RepoInfo, store: SnapshotStore, opts: StatusOptions): Promise<WorktreeStatus> {
  const scope = opts.pathspec === '' || opts.pathspec === '.' ? '.' : requirePath(opts.pathspec)
  return withReadOnlyIndex(runner, repo, store, opts.signal, async (exec) => {
    const branchRun = await exec(['symbolic-ref', '--short', '-q', 'HEAD'])
    const branch = branchRun.exitCode === 0 ? text(branchRun).trim() || null : null
    const head = await exec(['rev-parse', '--verify', '-q', 'HEAD^{commit}'])
    const unborn = head.exitCode !== 0
    const out = text(ok(await exec(STATUS_ARGS, { paths: [scope] }), 'git status'))
    return { branch, unborn, entries: parsePorcelainV2(out) }
  })
}

/**
 * 一个已跟踪文件工作区相对 `HEAD` 的差异（`--unified=0`）。未跟踪文件、尚无提交的仓库由调用方按整文件新增处理
 * （`diff HEAD` 对它们输出为空或失败）。
 */
export async function worktreeDiff(runner: GitRunner, repo: RepoInfo, store: SnapshotStore, opts: WorktreeDiffOptions): Promise<Extract<FileDiff, { kind: 'text' | 'binary' }>> {
  const path = requirePath(opts.path)
  return withReadOnlyIndex(runner, repo, store, opts.signal, async (exec) => {
    const r = await exec(DIFF_ARGS, { paths: [path], maxStdoutBytes: opts.maxBytes ?? DEFAULT_MAX_DIFF_BYTES })
    return parseUnifiedDiff(text(ok(r, 'git diff HEAD'))) as Extract<FileDiff, { kind: 'text' | 'binary' }>
  })
}

/** 当前文件里相对 `HEAD` 新增（`add`）或修改（`mod`）的一行；`mod` 带被它替换的旧行原文。 */
export type WorktreeLineChange =
  | { readonly kind: 'add'; readonly line: number }
  | { readonly kind: 'mod'; readonly line: number; readonly before: string }

/** 行级差异：新增 / 修改行（当前文件 1 起行号），与没有新行可配的被删旧行（打在当前文件第 `afterLine` 行之后，0 = 文件开头）。 */
export interface WorktreeLineDiff {
  readonly lines: readonly WorktreeLineChange[]
  readonly deletions: readonly { readonly afterLine: number; readonly text: string }[]
}

/**
 * F042 FR-010 返修 6b：`--unified=0` 的 hunk 按行配对。每个 hunk 的前 min(旧行数, 新行数) 行标 `mod` 并带被替换的旧行，
 * 多出的新行标 `add`，多出的旧行合成一条删除、打在该 hunk 最后一个新行之后（纯删除 hunk 打在 git 给的 `newStart` 之后）。
 * 只看 `-` / `+` 行（`\ No newline` 标记行解析时已去掉，`--unified=0` 没有上下文行）。
 */
export function worktreeLinesOf(hunks: readonly WorkspaceDiffHunk[]): WorktreeLineDiff {
  const lines: WorktreeLineChange[] = []
  const deletions: { afterLine: number; text: string }[] = []
  for (const h of hunks) {
    const olds = h.lines.filter(l => l.startsWith('-')).map(l => l.slice(1))
    const news = h.lines.filter(l => l.startsWith('+')).map(l => l.slice(1))
    const paired = Math.min(olds.length, news.length)
    for (let i = 0; i < news.length; i++) {
      const line = h.newStart + i
      lines.push(i < paired ? { kind: 'mod', line, before: olds[i] as string } : { kind: 'add', line })
    }
    if (olds.length > paired) deletions.push({ afterLine: news.length === 0 ? h.newStart : h.newStart + news.length - 1, text: olds.slice(paired).join('\n') })
  }
  return { lines, deletions }
}

/** 解析 `git status --porcelain=v2 -z`（`--no-renames` 下没有 `2` 记录；`u` 未合并按修改）。 */
export function parsePorcelainV2(out: string): WorktreeChange[] {
  const entries: WorktreeChange[] = []
  const records = out.split('\0')
  for (let i = 0; i < records.length; i++) {
    const record = records[i] as string
    if (record === '') continue
    const type = record[0]
    if (type === '?') { entries.push({ path: record.slice(2), kind: 'untracked' }); continue }
    if (type === '1') {
      // 1 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <path>
      const m = /^1 (\S\S) \S+ \S+ \S+ \S+ \S+ \S+ (.*)$/s.exec(record)
      if (m === null) continue
      const kind = kindOf(m[1] as string)
      if (kind !== undefined) entries.push({ path: m[2] as string, kind })
      continue
    }
    if (type === 'u') {
      const m = /^u \S\S \S+ \S+ \S+ \S+ \S+ \S+ \S+ \S+ (.*)$/s.exec(record)
      if (m !== null) entries.push({ path: m[1] as string, kind: 'modified' })
      continue
    }
    if (type === '2') i++ // 防御：重命名记录后面跟一段原路径
  }
  return entries
}

/** XY：X 为 index 相对 HEAD，Y 为工作区相对 index；合并成工作区相对 HEAD。 */
function kindOf(xy: string): WorktreeChangeKind | undefined {
  const [x, y] = [xy[0], xy[1]]
  if (x === 'A') return y === 'D' ? undefined : 'added' // 暂存了新增、又从盘上删掉：HEAD 与工作区都没有
  if (x === 'D' || y === 'D') return 'deleted'
  return 'modified'
}
