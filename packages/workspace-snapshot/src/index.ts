/**
 * `@qiaozhi/orkest-workspace-snapshot` —— 派工前后的工作区快照（F015 T005–T007，design §2「git 命令与解析」）。
 *
 * 库包：**不导出 `apply`、不注册服务、不持有状态**（同 `orkest-cli-detection`）。core-service 的 `orkestWorkspace`
 * value-import 本包（库包允许，静默失效 #5）；git 一律经调用方交进来的 `ctx.subprocess`（静默失效 #1）。
 * 配方对齐上游 `@deepseek-ai/dsh-workspace-changes`（只抄做法，不 import 它），外加三项命令级覆盖（DQ-002）。
 */
export { buildGitCommand, CORE_OVERRIDES, filterOverrides, GIT_FIXED_ENV, parseFilterDrivers } from './command.ts'
export { DEFAULT_MAX_FILE_BYTES, listChanges } from './changes.ts'
export { fileDiff, readBlob, treeEntry } from './diff.ts'
export { SnapshotError } from './errors.ts'
export { locateRepo } from './repo.ts'
export { normalizeRelPath } from './paths.ts'
export { PATCH_MAX_BYTES, restorePreview, writePatch } from './patch.ts'
export { subprocessGitRunner } from './runner.ts'
export { takeSnapshot } from './snapshot.ts'
export { filterDrivers } from './temp-index.ts'
export { statusOf, worktreeDiff, worktreeLinesOf } from './worktree.ts'

export type { ChangedFile, ChangeSummary } from './changes.ts'
export type { CommandSpec, GitCommand } from './command.ts'
export type { FileDiff, TreeEntry, WorkspaceDiffHunk } from './diff.ts'
export type { SnapshotErrorCode } from './errors.ts'
export type { RepoInfo, SnapshotStore } from './exec.ts'
export type { PatchResult, RestorePreviewFile } from './patch.ts'
export type { RepoLocation } from './repo.ts'
export type { GitRunner, GitRunOptions, GitRunResult, SubprocessHandleLike, SubprocessLike } from './runner.ts'
export type { SnapshotOptions } from './snapshot.ts'
export type { StatusOptions, WorktreeChange, WorktreeChangeKind, WorktreeDiffOptions, WorktreeLineChange, WorktreeLineDiff, WorktreeStatus } from './worktree.ts'
