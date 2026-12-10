/**
 * F042 T010（`FR-006`、`IR-003`、`NFR-003` / `NFR-004`；design §4 / §5）—— 项目面的只读 git 信息。
 *
 * - git 一律经库包 `@qiaozhi/orkest-workspace-snapshot`（`locateRepo` / `statusOf` / `worktreeDiff`）与宿主 `ctx.subprocess`
 *   交来的 runner（#1 / #30）：临时 index、清空 filter 驱动、不写对象；私有对象目录与快照同一根（`<root>/<repoKey>/objects`）。
 * - **只看项目根以内**：命令按项目根相对仓库根的 `workdirRel` 限定，结果再按它过滤一次，并换成项目根相对路径。
 * - **路径**：先过 F012 文件接口同一白名单（`ProjectFiles.resolveFile`），再换成仓库根相对路径、经库包放在 `--` 之后（#32 同类）。
 * - **时长**：一次读取（其中全部 git 进程）共用一个 `AbortSignal`，总上限 {@link PROJECT_GIT_TIMEOUT_MS}，到点即 `timeout`。
 * - 不缓存跨请求的结果；拒绝一律结构化、不抛错。
 */
import { join } from 'node:path'

import { locateRepo, SnapshotError, statusOf, worktreeDiff, worktreeLinesOf } from '@qiaozhi/orkest-workspace-snapshot'
import type { GitRunner, RepoInfo, SnapshotStore, WorktreeChange } from '@qiaozhi/orkest-workspace-snapshot'
import type { CoreStore } from '@qiaozhi/orkest-core-storage'

import type { Rejection } from './dispatch-types.ts'
import type { ProjectFiles } from './project-files.ts'
import { reject } from './rejection.ts'

/** 一次 git 读取（含其中全部 git 进程）的总时长上限（NFR-003）。 */
export const PROJECT_GIT_TIMEOUT_MS = 5000
/** `changed` 最多返回的条数；`count` 是真实总数。 */
export const MAX_PROJECT_GIT_CHANGED = 2000

export type ProjectGitChangeKind = 'added' | 'modified' | 'deleted' | 'untracked'

export interface ProjectGitInput { readonly projectId: string; readonly repoId: string }
export interface ProjectFileDiffInput { readonly projectId: string; readonly repoId: string; readonly path: string }

export interface ProjectGitStatus {
  /** 当前分支；分离 HEAD 为 null。 */
  readonly branch: string | null
  /** 仓库还没有任何提交：项目根内的文件全按新增。 */
  readonly unborn: boolean
  /** 仓库根在项目根之上（只统计项目根以内）。 */
  readonly repoRootAbove: boolean
  /** 项目根相对路径；按路径排序，最多 {@link MAX_PROJECT_GIT_CHANGED} 条。 */
  readonly changed: readonly { readonly path: string; readonly kind: ProjectGitChangeKind }[]
  readonly count: number
  readonly truncated: boolean
}

export interface ProjectFileDiffView {
  /**
   * 相对 `HEAD` 新增 / 修改的行（当前文件的 1 起行号）。每个 hunk 按行配对（FR-010 返修 6b）：前 min(旧行数, 新行数) 行为
   * `mod`、带被替换的旧行原文 `before`（预览悬停「修改前：…」），多出的新行为 `add`。
   */
  readonly lines: readonly ({ readonly kind: 'add'; readonly line: number } | { readonly kind: 'mod'; readonly line: number; readonly before: string })[]
  /** 没有新行可配的被删旧行：在当前文件第 `afterLine` 行之后（0 = 文件开头）删掉了 `text`。 */
  readonly deletions: readonly { readonly afterLine: number; readonly text: string }[]
}

export interface ProjectGitServiceDeps {
  readonly store: Pick<CoreStore, 'get'>
  readonly files: ProjectFiles
  /** 经 `ctx.subprocess` 的 git runner；宿主没有 subprocess 时 undefined（→ `git_unavailable`）。 */
  readonly runner: () => GitRunner | undefined
  /** 私有对象目录的根（与快照同一根）。 */
  readonly snapshotRoot: string
  /** 测试用：总时长上限（缺省 {@link PROJECT_GIT_TIMEOUT_MS}）。 */
  readonly timeoutMs?: number
}

const isRejection = (v: unknown): v is Rejection => typeof v === 'object' && v !== null && (v as { ok?: unknown }).ok === false
const NO_GIT = (detail?: string): Rejection => reject('git_unavailable', detail === undefined ? '本机没有可用的 git' : `本机没有可用的 git：${detail}`)
const NOT_A_REPO = (): Rejection => reject('not_a_repo', '这个目录不在 git 仓库里')
const TIMEOUT = (): Rejection => reject('timeout', 'git 读取超时')
/** 输出超过上限：状态接口没有 `too_large` 这个码（design §4），报 `git_unavailable` 并写明原因；单文件 diff 报 `too_large`（F042-CODE-007）。 */
const STATUS_TOO_LARGE = (): Rejection => reject('git_unavailable', '改动太多，git 状态输出超过上限，读不出改动清单')
const DIFF_TOO_LARGE = (): Rejection => reject('too_large', '改动太大，不能显示差异')

/** 仓库根相对路径 → 项目根相对路径；不在项目根以内为 undefined。 */
function underProject(workdirRel: string, repoPath: string): string | undefined {
  const p = repoPath.replace(/\/+$/u, '')
  if (workdirRel === '') return p === '' ? undefined : p
  return p.startsWith(`${workdirRel}/`) ? p.slice(workdirRel.length + 1) : undefined
}

export class ProjectGitService {
  readonly #deps: ProjectGitServiceDeps

  constructor(deps: ProjectGitServiceDeps) {
    this.#deps = deps
  }

  /** 分支与项目根以内的改动（design §5 第 1～3 步）。 */
  async status(input: ProjectGitInput, signal?: AbortSignal): Promise<ProjectGitStatus | Rejection> {
    const root = await this.#deps.files.rootOf(input)
    if (isRejection(root)) return root
    return this.#withRepo(root, signal, STATUS_TOO_LARGE, async (runner, repo, store, sig) => {
      const st = await statusOf(runner, repo, store, { pathspec: repo.workdirRel, signal: sig })
      const changed = this.#inProject(st.entries, repo.workdirRel, st.unborn)
      return {
        branch: st.branch, unborn: st.unborn, repoRootAbove: repo.workdirRel !== '',
        changed: changed.slice(0, MAX_PROJECT_GIT_CHANGED), count: changed.length, truncated: changed.length > MAX_PROJECT_GIT_CHANGED,
      }
    })
  }

  /**
   * 一个文件相对 `HEAD` 的行级差异（design §5 第 4 步）。尚无提交、或该文件未跟踪时整文件按新增，不起 `git diff`；
   * 没有改动时为空。
   */
  async fileDiff(input: ProjectFileDiffInput, signal?: AbortSignal): Promise<ProjectFileDiffView | Rejection> {
    const file = await this.#deps.files.resolveFile(input)
    if (isRejection(file)) return file
    return this.#withRepo(file.root, signal, DIFF_TOO_LARGE, async (runner, repo, store, sig) => {
      const repoPath = repo.workdirRel === '' ? file.path : `${repo.workdirRel}/${file.path}`
      const st = await statusOf(runner, repo, store, { pathspec: repoPath, signal: sig })
      const entry = st.entries.find(e => e.path === repoPath)
      if (st.unborn || entry?.kind === 'untracked') return this.#wholeFileAdded(input)
      if (entry === undefined) return { lines: [], deletions: [] }
      const diff = await worktreeDiff(runner, repo, store, { path: repoPath, signal: sig })
      if (diff.kind === 'binary') return reject('binary', '二进制文件，不能预览')
      return worktreeLinesOf(diff.hunks)
    })
  }

  /** 定位仓库、建一次读取共用的 signal，把库包失败映射成结构化拒绝（输出超上限按接口各自的码，`tooLarge`）。 */
  async #withRepo<T>(root: string, signal: AbortSignal | undefined, tooLarge: () => Rejection, work: (runner: GitRunner, repo: RepoInfo, store: SnapshotStore, signal: AbortSignal) => Promise<T | Rejection>): Promise<T | Rejection> {
    const runner = this.#deps.runner()
    if (runner === undefined) return NO_GIT()
    // 不用 `AbortSignal.timeout`：它的计时器不占事件循环，进程里只剩挂住的 git 时等不到超时
    const deadline = new AbortController()
    const timer = setTimeout(() => { deadline.abort(new DOMException('git 读取超时', 'TimeoutError')) }, this.#deps.timeoutMs ?? PROJECT_GIT_TIMEOUT_MS)
    const sig = signal === undefined ? deadline.signal : AbortSignal.any([deadline.signal, signal])
    try {
      const located = await locateRepo(runner, root, sig)
      if (!located.ok) return located.reason === 'no_repo' ? NOT_A_REPO() : NO_GIT(located.detail)
      const store: SnapshotStore = { objectsDir: join(this.#deps.snapshotRoot, located.repo.repoKey, 'objects') }
      return await work(runner, located.repo, store, sig)
    } catch (error) {
      if (error instanceof SnapshotError) {
        if (error.code === 'timeout' || error.code === 'aborted') return TIMEOUT()
        if (error.code === 'output_too_large') return tooLarge()
        if (error.code === 'invalid_path') return reject('path_outside_root', '这个路径不在项目目录内，或不提供查看')
        return NO_GIT(error.message)
      }
      if (sig.aborted) return TIMEOUT()
      return NO_GIT(error instanceof Error ? error.message : String(error))
    } finally {
      clearTimeout(timer)
    }
  }

  /** 只留项目根以内的改动，换成项目根相对路径并排序；尚无提交时全按新增。 */
  #inProject(entries: readonly WorktreeChange[], workdirRel: string, unborn: boolean): { readonly path: string; readonly kind: ProjectGitChangeKind }[] {
    const out: { path: string; kind: ProjectGitChangeKind }[] = []
    for (const e of entries) {
      const path = underProject(workdirRel, e.path)
      if (path !== undefined) out.push({ path, kind: unborn ? 'added' : e.kind })
    }
    return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  }

  /** 整文件新增：经文件接口读（同一白名单与校验后打开），按行数标新增。 */
  async #wholeFileAdded(input: ProjectFileDiffInput): Promise<ProjectFileDiffView | Rejection> {
    const read = await this.#deps.files.readFile(input)
    if (isRejection(read)) return read
    const parts = read.content.split('\n')
    const count = read.content === '' ? 0 : parts.length - (read.content.endsWith('\n') ? 1 : 0)
    return { lines: Array.from({ length: count }, (_, i) => ({ kind: 'add' as const, line: i + 1 })), deletions: [] }
  }
}
