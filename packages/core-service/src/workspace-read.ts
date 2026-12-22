/**
 * F015 T011 — `orkestWorkspace` 的只读实现（spec FR-002 / FR-003 / FR-004 / IR-002 / IR-006；design §4）。
 *
 * 全部只读、不写工作区。路径白名单（静默失效候选 3）：
 * - diff / patch / restorePreview 的路径（仓库相对）须在该执行的变更清单里；
 * - readFile / revisionDiff 的路径（工作区相对，即交付件的声明路径）须是后快照树里的普通文件（100644 / 100755）。
 * 不在白名单里即返回 `path_not_in_change_set`，**不进 git 命令行**；库包另以 `--` 与 `GIT_LITERAL_PATHSPECS=1` 兜底。
 */
import type { DeclaredOutputsEntry, OrkestWorkspaceService, RestorePreviewFileView, WorkspaceChangedFile, WorkspaceChangeSet, WorkspaceFileDiff, WorkspaceReadRejection } from '@qiaozhi/orkest-contracts'
import { effectiveTaskOf, roomTaskIndexOf } from '@qiaozhi/orkest-core-domain'
import type { RoomTaskLookup, WorkspaceSnapshotRecord } from '@qiaozhi/orkest-core-domain'
import type { CoreStore } from '@qiaozhi/orkest-core-storage'

import { posix } from 'node:path'

import { repoRefOfRow, workspaceOfDispatch } from './dispatch-workspace.ts'
import type { ChangeSummaryLike, RepoRef, SnapshotBackend } from './workspace-backend.ts'
import { MAX_DECLARED_OUTPUT_BYTES } from './workspace-capture.ts'
import { overlapsOf } from './workspace-overlap.ts'

export interface WorkspaceReaderDeps {
  readonly store: CoreStore
  /** 全局工作目录：只作没有 `workspace_path` 的派工的回退（#48）。 */
  readonly fallbackWorkspace: string
  readonly backend: () => SnapshotBackend | undefined
}

const REGULAR_FILE = new Set(['100644', '100755'])
/** 变更清单缓存的条目上限（按插入顺序淘汰最早的）。 */
const CHANGE_CACHE_LIMIT = 256

function reject(code: WorkspaceReadRejection['code'], message: string): WorkspaceReadRejection {
  return { ok: false, code, message }
}

type Ready = { readonly row: WorkspaceSnapshotRecord; readonly repo: RepoRef; readonly backend: SnapshotBackend; readonly before?: string; readonly after: string }

export class WorkspaceReader implements OrkestWorkspaceService {
  readonly #deps: WorkspaceReaderDeps

  constructor(deps: WorkspaceReaderDeps) {
    this.#deps = deps
  }

  async listChangeSets(taskId: string, signal?: AbortSignal): Promise<readonly WorkspaceChangeSet[] | WorkspaceReadRejection> {
    const { store } = this.#deps
    const rows = store.list('workspace_snapshots')
    const executions = store.list('executions')
    const rooms = roomTaskIndexOf(store.list('rooms'))
    const mine = rows.filter(r => snapshotTaskOf(store, r, rooms) === taskId).sort((a, b) => (b.window_start ?? '').localeCompare(a.window_start ?? ''))
    const backend = this.#deps.backend()
    const out: WorkspaceChangeSet[] = []
    for (const row of mine) {
      const ready = row.before_tree !== undefined && row.after_tree !== undefined && row.repo_key !== undefined && backend !== undefined
      const summary = ready ? await this.#listChanges(backend, repoRefOfRow(this.#deps, row), row.before_tree!, row.after_tree!, signal) : undefined
      out.push({
        execution_id: row.execution_id, dispatch_id: row.dispatch_id, state: row.state, late: row.state === 'late',
        ...(row.skip_reason === undefined ? {} : { skip_reason: row.skip_reason }), ...(row.failure === undefined ? {} : { failure: row.failure }),
        ...(row.before_at === undefined ? {} : { before_at: row.before_at }), ...(row.after_at === undefined ? {} : { after_at: row.after_at }),
        overlaps: row.state === 'not_delivered' ? [] : overlapsOf(rows, executions, row, row.window_start, row.after_at, r => workspaceOfDispatch(this.#deps, store.get('dispatches', r.dispatch_id) ?? {})),
        files: (summary?.files ?? []).map(f => toWorkspaceFile(f, row.workdir_rel ?? '')), total: summary?.total ?? 0,
        ...(row.declared_results === undefined ? {} : { declared_results: row.declared_results }),
        // F015-CODE-006 / 015：资源视图据结算完成时刻决定是否继续等产出；用户登记据树 id 记取差基线。
        ...(row.declared_settled_at === undefined ? {} : { declared_settled_at: row.declared_settled_at }),
        ...(row.before_tree === undefined ? {} : { before_tree: row.before_tree }), ...(row.after_tree === undefined ? {} : { after_tree: row.after_tree }),
      })
    }
    return out
  }

  async diff(executionId: string, path: string, signal?: AbortSignal): Promise<WorkspaceFileDiff | WorkspaceReadRejection> {
    const ready = await this.#inChangeSet(executionId, [path], signal)
    if ('code' in ready) return ready
    const entry = ready.listed?.get(path)
    return ready.backend.fileDiff(ready.repo, ready.before, ready.after, entry?.repoPath ?? toRepoPath(path, ready.repo.workdirRel), signal, entry?.oldRepoPath)
  }

  async patch(executionId: string, direction: 'forward' | 'reverse', paths: readonly string[] | undefined, outFile: string, signal?: AbortSignal) {
    const ready = await this.#inChangeSet(executionId, paths ?? [], signal)
    if ('code' in ready) return ready
    if (ready.before === undefined) return reject('no_snapshot', '这次派工没有前快照，无法导出补丁')
    const result = await ready.backend.writePatch(ready.repo, ready.before, ready.after, direction, paths?.flatMap(p => repoPathsOf(ready, p)), outFile, signal)
    if (result.ok) return result
    return { ...reject('patch_too_large', '补丁超过上限，请按文件导出'), largest: result.largest }
  }

  async restorePreview(executionId: string, paths: readonly string[], signal?: AbortSignal): Promise<readonly RestorePreviewFileView[] | WorkspaceReadRejection> {
    const ready = await this.#inChangeSet(executionId, paths, signal)
    if ('code' in ready) return ready
    if (ready.before === undefined) return reject('no_snapshot', '这次派工没有前快照，无法预览恢复')
    const repoPaths = paths.map(p => ready.listed?.get(p)?.repoPath ?? toRepoPath(p, ready.repo.workdirRel))
    const files = await ready.backend.restorePreview(ready.repo, ready.before, ready.after, repoPaths, signal)
    return files.map(f => ({ ...f, path: toWorkspacePath(f.path, ready.repo.workdirRel) }))
  }

  async readFile(executionId: string, path: string, opts: { readonly maxBytes?: number; readonly signal?: AbortSignal } = {}) {
    const ready = this.#ready(executionId)
    if ('code' in ready) return ready
    if (!isPlainRelative(path)) return reject('path_not_in_change_set', `不是后快照里的普通文件：${path}`)
    const entry = await ready.backend.treeEntry(ready.repo, ready.after, treePathOf(ready.repo, path), opts.signal).catch(() => undefined)
    if (entry === undefined || !REGULAR_FILE.has(entry.mode)) return reject('path_not_in_change_set', `不是后快照里的普通文件：${path}`)
    const max = opts.maxBytes ?? MAX_DECLARED_OUTPUT_BYTES
    if (entry.size > max) return reject('too_large', `${path} 超过 ${max} 字节`)
    try {
      return { ok: true as const, bytes: await ready.backend.readBlob(ready.repo, entry.blob, max, opts.signal), blob: entry.blob }
    } catch { return reject('snapshot_incomplete', `快照对象读不出：${path}`) }
  }

  async revisionDiff(executionId: string, path: string, signal?: AbortSignal): Promise<WorkspaceFileDiff | WorkspaceReadRejection> {
    const ready = this.#ready(executionId)
    if ('code' in ready) return ready
    if (!isPlainRelative(path)) return reject('path_not_in_change_set', `不是后快照里的普通文件：${path}`)
    const entry = await ready.backend.treeEntry(ready.repo, ready.after, treePathOf(ready.repo, path), signal).catch(() => undefined)
    if (entry === undefined || !REGULAR_FILE.has(entry.mode)) return reject('path_not_in_change_set', `不是后快照里的普通文件：${path}`)
    return ready.backend.fileDiff(ready.repo, ready.before, ready.after, treePathOf(ready.repo, path), signal)
  }

  listDeclaredOutputs(opts: { readonly since?: string } = {}): readonly DeclaredOutputsEntry[] {
    const { store } = this.#deps
    const rooms = roomTaskIndexOf(store.list('rooms'))
    return store.list('workspace_snapshots')
      .map(r => ({ r, taskId: snapshotTaskOf(store, r, rooms) }))
      .filter(({ r, taskId }) => taskId !== undefined && r.declared_settled_at !== undefined && (r.declared_results?.length ?? 0) > 0 && (opts.since === undefined || r.declared_settled_at > opts.since))
      .map(({ r, taskId }) => ({
        execution_id: r.execution_id, dispatch_id: r.dispatch_id, task_id: taskId!, snapshot_state: r.state, declared_results: r.declared_results!,
        declared_settled_at: r.declared_settled_at!, ...(r.before_tree === undefined ? {} : { before_tree: r.before_tree }), ...(r.after_tree === undefined ? {} : { after_tree: r.after_tree }),
      }))
  }

  /** BUG-20261215007：读取单次执行的工作区变更清单（复用不可变树缓存；无前后快照或读失败返回 undefined）。 */
  async changedFilesOfExecution(executionId: string, signal?: AbortSignal): Promise<readonly WorkspaceChangedFile[] | undefined> {
    const row = this.#deps.store.get('workspace_snapshots', executionId)
    const backend = this.#deps.backend()
    if (row === undefined || backend === undefined || row.before_tree === undefined || row.after_tree === undefined || row.repo_key === undefined) return undefined
    const summary = await this.#listChanges(backend, repoRefOfRow(this.#deps, row), row.before_tree, row.after_tree, signal)
    return summary?.files.map(f => toWorkspaceFile(f, row.workdir_rel ?? ''))
  }

  /** 变更清单按（仓库, 前树, 后树）缓存（F015-CODE-017）：树 id 不可变，结果也不变；读失败不缓存。 */
  readonly #changeCache = new Map<string, ChangeSummaryLike>()

  async #listChanges(backend: SnapshotBackend, repo: RepoRef, before: string, after: string, signal?: AbortSignal): Promise<ChangeSummaryLike | undefined> {
    const key = `${repo.repoKey}:${before}..${after}`
    const hit = this.#changeCache.get(key)
    if (hit !== undefined) return hit
    const listed = await backend.listChanges(repo, before, after, signal).catch(() => undefined)
    if (listed !== undefined) {
      if (this.#changeCache.size >= CHANGE_CACHE_LIMIT) this.#changeCache.delete(this.#changeCache.keys().next().value!)
      this.#changeCache.set(key, listed)
    }
    return listed
  }

  /** 有后快照可读的执行（前快照可缺：revisionDiff 以空为基线）。 */
  #ready(executionId: string): Ready | WorkspaceReadRejection {
    const row = this.#deps.store.get('workspace_snapshots', executionId)
    if (row === undefined) return reject('execution_not_found', `没有这次执行的快照记录：${executionId}`)
    const backend = this.#deps.backend()
    if (backend === undefined) return reject('unavailable', '快照后端不可用（宿主没有 subprocess）')
    if (row.after_tree === undefined || row.repo_key === undefined) return reject('no_snapshot', '这次派工没有后快照')
    return { row, repo: repoRefOfRow(this.#deps, row), backend, after: row.after_tree, ...(row.before_tree === undefined ? {} : { before: row.before_tree }) }
  }

  /** 路径白名单：清单里的工作区相对路径 → 仓库相对路径（重命名带旧路径）。 */
  async #inChangeSet(executionId: string, paths: readonly string[], signal?: AbortSignal): Promise<Listed | WorkspaceReadRejection> {
    const ready = this.#ready(executionId)
    if ('code' in ready) return ready
    // F015-CODE-012：没有前快照就没有清单可核对——不放行（以前直接返回，diff 等于跳过了白名单）。
    if (ready.before === undefined) return reject('no_snapshot', '这次派工没有前快照，没有可核对的变更清单')
    const listed = await this.#listChanges(ready.backend, ready.repo, ready.before, ready.after, signal)
    if (listed === undefined) return reject('snapshot_incomplete', '变更清单读不出')
    const map = listedMapOf(listed, ready.repo.workdirRel)
    const bad = paths.find(p => !map.has(p))
    if (bad !== undefined) return reject('path_not_in_change_set', `不在这次派工的变更清单里：${bad}`)
    return { ...ready, listed: map }
  }
}

type ListedEntry = { readonly repoPath: string; readonly oldRepoPath?: string }
type Listed = Ready & { readonly listed?: ReadonlyMap<string, ListedEntry> }

/**
 * F015-CODE-002：清单的路径基准是工作区（contracts `WorkspaceChangedFile`）。库包给的是仓库相对路径，这里换算：
 * 工作区内去掉 `workdir_rel` 前缀，工作区外得到 `../` 开头的相对路径；进 git 前再换回仓库相对。
 */
/**
 * 快照行的有效任务 = 其派工的有效任务（F011 FR-013；design §3 #20）。行上的 `task_id` 是创建时快照，只作审计。
 */
export function snapshotTaskOf(store: Pick<WorkspaceReaderDeps['store'], 'get'>, row: Pick<WorkspaceSnapshotRecord, 'dispatch_id'>, rooms: RoomTaskLookup): string | undefined {
  const d = store.get('dispatches', row.dispatch_id)
  return d === undefined ? undefined : effectiveTaskOf(d, rooms)
}

export function toWorkspacePath(repoPath: string, workdirRel: string): string {
  return workdirRel === '' ? repoPath : posix.relative(workdirRel, repoPath)
}

export function toRepoPath(workspacePath: string, workdirRel: string): string {
  return workdirRel === '' ? workspacePath : posix.normalize(posix.join(workdirRel, workspacePath))
}

function toWorkspaceFile<T extends { readonly path: string; readonly oldPath?: string }>(f: T, workdirRel: string): T {
  return { ...f, path: toWorkspacePath(f.path, workdirRel), ...(f.oldPath === undefined ? {} : { oldPath: toWorkspacePath(f.oldPath, workdirRel) }) }
}

function listedMapOf(listed: ChangeSummaryLike, workdirRel: string): ReadonlyMap<string, ListedEntry> {
  return new Map(listed.files.map(f => [toWorkspacePath(f.path, workdirRel), { repoPath: f.path, ...(f.oldPath === undefined ? {} : { oldRepoPath: f.oldPath }) }]))
}

/** 补丁按文件导出时，重命名的两侧一起带上。 */
function repoPathsOf(ready: Listed, workspacePath: string): readonly string[] {
  const e = ready.listed?.get(workspacePath)
  if (e === undefined) return [toRepoPath(workspacePath, ready.repo.workdirRel)]
  return e.oldRepoPath === undefined ? [e.repoPath] : [e.repoPath, e.oldRepoPath]
}

function treePathOf(repo: RepoRef, path: string): string {
  return repo.workdirRel === '' ? path : `${repo.workdirRel}/${path}`
}

/**
 * 交付件路径的形状兜底：只拒空、绝对路径与 `..`（与受理同口径，F015-CODE-012）。`-` / `:` 开头的文件名合法——
 * 进 git 时库包一律以 `--` 分隔、`GIT_LITERAL_PATHSPECS=1`，不会被当成选项或 pathspec magic。
 */
function isPlainRelative(path: string): boolean {
  return path !== '' && !path.startsWith('/') && !path.split('/').includes('..')
}
