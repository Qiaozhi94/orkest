/**
 * F015 的记录类型（spec DR-001 / DR-002 / DR-003；design §3）。
 *
 * 存储形状在 `core-storage/src/schema.ts`，两边由编译期断言双向对齐。新增字段一律 optional、枚举只追加（静默失效清单 #2），
 * 写入一律经 `CoreStore.put`（#11）。跨插件可见的形状在 `@qiaozhi/orkest-contracts` 的 `outputs.ts`。
 */
import type {
  DeclaredResult, FacetEnvelope, OutputRef, WorkspaceSkipReason, WorkspaceSnapshotState,
} from '@qiaozhi/orkest-contracts'

// 词表随记录类型一起由 core-domain 转出，core-storage 只依赖 core-domain。
export {
  DECLARED_OUTPUT_CALL_REJECTIONS, DECLARED_OUTPUT_SETTLE_REJECTIONS, FACET_SUBJECT_KINDS, SNAPSHOT_QUALITIES, WORKSPACE_SKIP_REASONS, WORKSPACE_SNAPSHOT_STATES,
} from '@qiaozhi/orkest-contracts'

/** 工作区快照行（主键 `execution_id`；一个派工只有一个执行）。 */
export interface WorkspaceSnapshotRecord {
  readonly execution_id: string
  readonly dispatch_id: string
  readonly task_id?: string
  /** `sha256(realpath(git common dir))` 前 16 位；无仓库时缺省。 */
  readonly repo_key?: string
  /** 工作区相对仓库根的 POSIX 路径（`''` 为仓库根）。 */
  readonly workdir_rel?: string
  /** F012：工作树根，供重叠判定区分同仓库的不同 worktree；历史行没有。 */
  readonly worktree_root?: string
  readonly state: WorkspaceSnapshotState
  readonly skip_reason?: WorkspaceSkipReason
  readonly before_tree?: string
  readonly after_tree?: string
  readonly before_at?: string
  readonly after_at?: string
  /** 窗口起点：`before_at`；前快照失败时取 `handing_off` 时刻（重叠判定用）。 */
  readonly window_start?: string
  readonly failure?: { readonly phase: 'before' | 'after'; readonly code: string; readonly detail?: string }
  readonly declared_results?: readonly DeclaredResult[]
  /** 交付件结算完成时刻：有值即不再结算（幂等判据）。 */
  readonly declared_settled_at?: string
}

export type OutputRefRecord = OutputRef
export type FacetEnvelopeRecord = FacetEnvelope
