/**
 * F015 — 产出（OutputRef）、facet（FacetEnvelope）与工作区快照的跨插件契约（spec FR-005–FR-010；design §3 / §4）。
 *
 * Core（core-service）与 Artifact 插件之间只经这里的类型协作（纯类型 import，静默失效清单 #5）。
 * 存储形状在 `core-storage/src/schema.ts`，新增字段一律 optional（#2）。
 */

/** dsh `attachments` 返回的文件引用（上游 `FileAttachmentRef` 的结构化副本；读取必须原样带回 `name`）。 */
export interface AttachmentRefLike {
  /** `sha256:<64 位小写 hex>`。 */
  readonly attachmentId: string
  readonly name: string
  readonly bytes: number
}

/** 工作区快照行的状态（design §3）。 */
export const WORKSPACE_SNAPSHOT_STATES = ['pending_before', 'before_ok', 'ok', 'late', 'failed', 'not_delivered', 'skipped_not_git'] as const
export type WorkspaceSnapshotState = (typeof WORKSPACE_SNAPSHOT_STATES)[number]

export const WORKSPACE_SKIP_REASONS = ['no_repo', 'git_unavailable'] as const
export type WorkspaceSkipReason = (typeof WORKSPACE_SKIP_REASONS)[number]

/** 声明交付件在调用时被拒的原因（design §4「`handoff` 的 `outputs` 参数」）。 */
export const DECLARED_OUTPUT_CALL_REJECTIONS = ['invalid_path', 'outside_workspace', 'is_directory', 'symlink', 'no_task'] as const
export type DeclaredOutputCallRejection = (typeof DECLARED_OUTPUT_CALL_REJECTIONS)[number]

/** 交付件结算时被拒的原因（design §3 `DeclaredResult`）。 */
export const DECLARED_OUTPUT_SETTLE_REJECTIONS = [
  'not_found', 'is_directory', 'symlink', 'outside_workspace', 'too_large', 'unreadable', 'store_corrupt', 'store_unavailable',
] as const
export type DeclaredOutputSettleRejection = (typeof DECLARED_OUTPUT_SETTLE_REJECTIONS)[number]

/** 一次 `handoff` 调用里声明的交付件（规范化结果；原始入参在 `HandoffSuggestion.args`）。 */
export interface DeclaredOutputs {
  readonly accepted: readonly { readonly path: string; readonly title?: string }[]
  readonly rejected: readonly { readonly path: string; readonly reason: DeclaredOutputCallRejection }[]
}

/** 交付件的结算结果（执行终态后由 Core 写进快照行）。 */
export interface DeclaredResult {
  readonly path: string
  readonly title?: string
  /** `snapshot`：后快照树里的普通文件；`capture`：覆盖范围外，终态时当场读盘落存。被拒时缺省。 */
  readonly origin?: 'snapshot' | 'capture'
  readonly blob?: string
  readonly capture_ref?: AttachmentRefLike
  readonly captured_at?: string
  readonly rejected?: DeclaredOutputSettleRejection
  /** 结算时冻结的快照质量（被拒时缺省；见 {@link SnapshotQuality}）。 */
  readonly quality?: SnapshotQuality
}

/** 回执里冻结的快照质量（design §3 revisions）。 */
export const SNAPSHOT_QUALITIES = ['ok', 'late', 'overlap', 'failed', 'none'] as const
export type SnapshotQuality = (typeof SNAPSHOT_QUALITIES)[number]

/** `orkest/outputs-declared` 事件（进程内）：交付件结算落盘后发出。 */
export interface OutputsDeclaredEvent {
  readonly execution_id: string
  readonly dispatch_id: string
  readonly task_id: string
  readonly snapshot_state: WorkspaceSnapshotState
  readonly declared_results: readonly DeclaredResult[]
}

export const OUTPUTS_DECLARED_EVENT = 'orkest/outputs-declared'

/** 变更清单的一项（design §4 `listChangeSets`）。 */
/**
 * 变更清单的一项。**路径一律相对工作区**（POSIX；F015-CODE-002）：与交付件声明、`readFile` / `revisionDiff`、Artifact 的
 * `source_path` 与 `OutputRef.source_path` 同一基准。工作区是仓库子目录时，工作区外（仓库其它目录）的改动以 `../` 开头并带
 * `outsideWorkspace`——它们照样列出、可看差异与导出补丁，但**不能登记为产出**（产出只认工作区内的文件）。
 */
export interface WorkspaceChangedFile {
  readonly path: string
  readonly oldPath?: string
  readonly status: 'added' | 'modified' | 'deleted' | 'renamed'
  readonly added: number
  readonly deleted: number
  readonly binary?: true
  readonly oversized?: true
  readonly outsideWorkspace?: true
}

/** 带行号的 hunk（与上游 `WorkspaceDiffHunk` 同形；F016 的 hunk hash 在此形状上定义）。 */
export interface WorkspaceDiffHunk {
  readonly oldStart: number
  readonly oldLines: number
  readonly newStart: number
  readonly newLines: number
  readonly lines: readonly string[]
}

export type WorkspaceFileDiff =
  | { readonly kind: 'text'; readonly hunks: readonly WorkspaceDiffHunk[]; readonly coarse: boolean }
  | { readonly kind: 'binary' }
  | { readonly kind: 'oversized' }
  | { readonly kind: 'snapshot_incomplete' }

/** 一个执行（= 一个派工）的变更集合（浏览器读）。 */
export interface WorkspaceChangeSet {
  readonly execution_id: string
  readonly dispatch_id: string
  readonly state: WorkspaceSnapshotState
  readonly skip_reason?: WorkspaceSkipReason
  readonly failure?: { readonly phase: 'before' | 'after'; readonly code: string; readonly detail?: string }
  readonly late: boolean
  readonly before_at?: string
  readonly after_at?: string
  /** 窗口重叠的其它派工。 */
  readonly overlaps: readonly string[]
  readonly files: readonly WorkspaceChangedFile[]
  readonly total: number
  readonly declared_results?: readonly DeclaredResult[]
  /** 交付件结算完成时刻（F015-CODE-006：资源视图据此判断还要不要等产出出现）。 */
  readonly declared_settled_at?: string
  /** 前 / 后快照树 id（F015-CODE-015：用户登记的 revision 据此记取差基线）。 */
  readonly before_tree?: string
  readonly after_tree?: string
}

/** OutputRef（system-design §3.6）：只是引用，Artifact 插件为它提供 immutable revision。 */
export interface OutputRef {
  readonly id: string
  readonly task_id: string
  readonly room_id?: string
  readonly dispatch_id?: string
  readonly execution_id?: string
  readonly kind: string
  /** 持久引用（含 `@<rev>`），例如 `artifact:art_x@2`。 */
  readonly target_ref: string
  readonly title: string
  /** 来源相对路径（POSIX；F016 检视成员给 Finding 锚点用，标题是自由文本不进协作元信息）。旧记录缺省、不回填。 */
  readonly source_path?: string
  readonly owner_capability: string
  readonly created_at: string
}

export interface OutputRefCreate {
  readonly kind: string
  readonly target_ref: string
  readonly title: string
  readonly source_path?: string
  readonly task_id: string
  readonly room_id?: string
  readonly dispatch_id?: string
  readonly execution_id?: string
}

/** FacetEnvelope（system-design §5.2）：正文在插件自己的 domain，Core 只存 envelope 与摘要。 */
export const FACET_SUBJECT_KINDS = ['task', 'room', 'dispatch', 'output'] as const
export type FacetSubjectKind = (typeof FACET_SUBJECT_KINDS)[number]

export interface FacetEnvelope {
  readonly id: string
  readonly owner_capability: string
  readonly subject_kind: FacetSubjectKind
  readonly subject_id: string
  readonly facet_kind: string
  readonly schema_version: number
  readonly state_ref: string
  /** 能力不可用时 Core 仍能显示的短文案，如「产出 3」。 */
  readonly summary?: string
  readonly updated_at: string
}

export interface FacetUpsert {
  readonly subject_kind: FacetSubjectKind
  readonly subject_id: string
  readonly facet_kind: string
  readonly schema_version: number
  readonly state_ref: string
  readonly summary?: string
}

export type OutputsRejection = { readonly ok: false; readonly code: 'owner_mismatch' | 'kind_not_registered' | 'capability_unavailable' | 'floating_ref' | 'invalid' | 'not_ready'; readonly message: string }
