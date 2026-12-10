/**
 * F015 — 快照后端接口（design §2：git 命令与解析归 `workspace-snapshot` 库包，Core 只编排）。
 *
 * 生产实现包一层库包（工作区固定、对象库路径由 Core 决定）；测试用内存替身测时序、超时与幂等。
 * 后端出错一律抛 {@link SnapshotFailure}（带失败码），不抛别的——调用方据码落快照行。
 */
import type { WorkspaceChangedFile, WorkspaceDiffHunk, WorkspaceFileDiff, WorkspaceSkipReason } from '@qiaozhi/orkest-contracts'

/** 已定位的仓库（快照行记 `repo_key` / `workdir_rel`）。 */
export interface RepoRef {
  readonly repoKey: string
  /** 工作区相对仓库根的 POSIX 路径（`''` 为仓库根）。 */
  readonly workdirRel: string
  /** F012：这个派工的工作目录。`repoKey` 是公共 git 目录的哈希，同仓库的 worktree 相同，工作树只能按它分（#48）。 */
  readonly workspace: string
}

/** 定位结果多带工作树根，写进快照行的 `worktree_root`，供重叠判定区分同仓库的不同 worktree。 */
export type LocatedRepo = RepoRef & { readonly root: string }

export type BackendLocation = { readonly ok: true; readonly repo: LocatedRepo } | { readonly ok: false; readonly reason: WorkspaceSkipReason; readonly detail?: string }

export const SNAPSHOT_FAILURE_CODES = ['timeout', 'git_failed', 'output_too_large', 'aborted'] as const
export type SnapshotFailureCode = (typeof SNAPSHOT_FAILURE_CODES)[number]

export class SnapshotFailure extends Error {
  readonly code: SnapshotFailureCode
  constructor(code: SnapshotFailureCode, message: string) {
    super(message)
    this.name = 'SnapshotFailure'
    this.code = code
  }
}

export interface ChangeSummaryLike {
  readonly files: readonly WorkspaceChangedFile[]
  readonly total: number
  readonly added: number
  readonly deleted: number
}

export type PatchOutcome = { readonly ok: true; readonly bytes: number } | { readonly ok: false; readonly code: 'patch_too_large'; readonly largest: readonly { readonly path: string; readonly bytes: number }[] }

export interface RestorePreviewEntry {
  readonly path: string
  readonly diff: WorkspaceFileDiff
  readonly modifiedSinceAfter: boolean
}

export interface TreeEntryLike {
  readonly mode: string
  readonly blob: string
  readonly size: number
}

export interface SnapshotBackend {
  /** 定位目录所在仓库（结果由调用方按目录缓存）。 */
  locate(workspace: string, signal?: AbortSignal): Promise<BackendLocation>
  /** 拍一个只读快照（临时 index + 私有对象库），返回树 id。`label` 只用于日志与诊断。 */
  snapshot(repo: RepoRef, opts: { readonly signal?: AbortSignal; readonly label: string }): Promise<{ readonly tree: string }>
  treeEntry(repo: RepoRef, tree: string, path: string, signal?: AbortSignal): Promise<TreeEntryLike | undefined>
  readBlob(repo: RepoRef, blob: string, maxBytes: number, signal?: AbortSignal): Promise<Uint8Array>
  listChanges(repo: RepoRef, before: string, after: string, signal?: AbortSignal): Promise<ChangeSummaryLike>
  /** @param oldPath - 重命名时的旧路径（仓库相对），旧侧按它取内容。 */
  fileDiff(repo: RepoRef, before: string | undefined, after: string, path: string, signal?: AbortSignal, oldPath?: string): Promise<WorkspaceFileDiff>
  writePatch(repo: RepoRef, before: string, after: string, direction: 'forward' | 'reverse', paths: readonly string[] | undefined, outFile: string, signal?: AbortSignal): Promise<PatchOutcome>
  restorePreview(repo: RepoRef, before: string, after: string, paths: readonly string[], signal?: AbortSignal): Promise<readonly RestorePreviewEntry[]>
}

export type { WorkspaceDiffHunk }

/** 后端异常 → 失败码（非 SnapshotFailure 一律 git_failed，原因留在 detail）。 */
export function failureOf(error: unknown): { readonly code: SnapshotFailureCode; readonly detail: string } {
  if (error instanceof SnapshotFailure) return { code: error.code, detail: error.message }
  return { code: 'git_failed', detail: error instanceof Error ? error.message : String(error) }
}
