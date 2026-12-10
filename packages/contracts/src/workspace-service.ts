/**
 * F015 — Core 服务 `orkestWorkspace` 的跨插件契约（spec IR-002 / FR-002 / FR-003；design §4「orkestWorkspace」）。
 *
 * 服务端（Artifact 插件）与浏览器（资源视图经 Remote）共用这些形状。全部只读；路径一律过白名单
 * （该执行的变更清单，或后快照树里的普通文件），不在白名单里返回 `path_not_in_change_set`，不进 git 命令行。
 */
import type { DeclaredResult, WorkspaceChangeSet, WorkspaceFileDiff, WorkspaceSnapshotState } from './outputs.ts'

export type WorkspaceReadRejection = {
  readonly ok: false
  readonly code: 'path_not_in_change_set' | 'execution_not_found' | 'no_snapshot' | 'snapshot_incomplete' | 'too_large' | 'patch_too_large' | 'unavailable'
  readonly message: string
  /** `patch_too_large` 时：最大的几个文件（让用户按文件导出）。 */
  readonly largest?: readonly { readonly path: string; readonly bytes: number }[]
}

/** 已结算交付件的执行（插件启动对账用）。 */
export interface DeclaredOutputsEntry {
  readonly execution_id: string
  readonly dispatch_id: string
  readonly task_id: string
  readonly snapshot_state: WorkspaceSnapshotState
  readonly declared_results: readonly DeclaredResult[]
  readonly declared_settled_at: string
  /** 前 / 后快照树（revision 取差基线用）。 */
  readonly before_tree?: string
  readonly after_tree?: string
}

export interface RestorePreviewFileView {
  readonly path: string
  readonly diff: WorkspaceFileDiff
  readonly modifiedSinceAfter: boolean
}

/** `ctx.orkestWorkspace`（服务端）。 */
export interface OrkestWorkspaceService {
  /** 任务下各执行（= 派工）的快照与变更清单（按派工倒序）。 */
  listChangeSets(taskId: string, signal?: AbortSignal): Promise<readonly WorkspaceChangeSet[] | WorkspaceReadRejection>
  /** 单文件前 → 后的带行号差异（path 须在该执行的变更清单里）。 */
  diff(executionId: string, path: string, signal?: AbortSignal): Promise<WorkspaceFileDiff | WorkspaceReadRejection>
  /** 补丁写到 `outFile`（正向 / 反向，`git apply` 可用）；超过 64 MiB → `patch_too_large`。 */
  patch(executionId: string, direction: 'forward' | 'reverse', paths: readonly string[] | undefined, outFile: string, signal?: AbortSignal): Promise<{ readonly ok: true; readonly bytes: number } | WorkspaceReadRejection>
  /** 选中文件的恢复预览（当前工作区 → 前快照）；不写工作区。 */
  restorePreview(executionId: string, paths: readonly string[], signal?: AbortSignal): Promise<readonly RestorePreviewFileView[] | WorkspaceReadRejection>
  /** 后快照树里一个普通文件的字节（服务端调用者用；上限缺省 64 MiB）。 */
  readFile(executionId: string, path: string, opts?: { readonly maxBytes?: number; readonly signal?: AbortSignal }): Promise<{ readonly ok: true; readonly bytes: Uint8Array; readonly blob: string } | WorkspaceReadRejection>
  /** 一个执行在前快照与后快照之间、单文件的差异（revision 取差基线用；前快照没有该文件 → 以空为基线）。 */
  revisionDiff(executionId: string, path: string, signal?: AbortSignal): Promise<WorkspaceFileDiff | WorkspaceReadRejection>
  /** 已结算交付件的执行（`declared_settled_at > since`，缺省全部）。 */
  listDeclaredOutputs(opts?: { readonly since?: string }): readonly DeclaredOutputsEntry[]
}
