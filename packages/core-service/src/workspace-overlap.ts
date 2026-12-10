/**
 * F015 — 窗口重叠与回执质量（design §5「窗口重叠」「交付件结算」；spec FR-004）。纯派生，不落盘；
 * revision 登记时的质量在交付件结算时冻结进 `DeclaredResult.quality`。
 */
import type { SnapshotQuality } from '@qiaozhi/orkest-contracts'
import { TERMINAL_OBSERVED_STATES } from '@qiaozhi/orkest-core-domain'
import type { ExecutionRef, ObservedState, WorkspaceSnapshotRecord } from '@qiaozhi/orkest-core-domain'

const TERMINAL = new Set<ObservedState>(TERMINAL_OBSERVED_STATES)

/**
 * F012（F012-DOC-008）：两行算不算同一工作区。都有仓库：`repo_key` 相等且工作树根相等（同仓库的不同 worktree 不算；历史行没有
 * `worktree_root`，只比 `repo_key`，保持现状）；同一 worktree 的不同子目录仍算，变更清单本来就含工作区外的改动。
 * 都没有仓库：比两条派工的工作目录。
 */
function sameWorkspace(a: WorkspaceSnapshotRecord, b: WorkspaceSnapshotRecord, dirOf: (row: WorkspaceSnapshotRecord) => string): boolean {
  if (a.repo_key !== b.repo_key) return false
  if (a.repo_key === undefined) return dirOf(a) === dirOf(b)
  return a.worktree_root === undefined || b.worktree_root === undefined || a.worktree_root === b.worktree_root
}

/** 同一仓库（无仓库时同一工作区）里与区间 [from, to] 相交的其它执行的派工 id。只认已闭合的窗口与仍在运行的执行。 */
export function overlapsOf(
  rows: readonly WorkspaceSnapshotRecord[], executions: readonly ExecutionRef[], self: WorkspaceSnapshotRecord, from: string | undefined, to: string | undefined,
  /** 行所属派工的工作目录（无仓库时比它）。 */
  dirOf: (row: WorkspaceSnapshotRecord) => string,
): readonly string[] {
  if (from === undefined) return []
  const running = new Set(executions.filter(e => !TERMINAL.has(e.observed_state)).map(e => e.execution_id))
  const known = new Set(executions.map(e => e.execution_id))
  const end = to ?? '9999'
  const out: string[] = []
  for (const r of rows) {
    if (r.execution_id === self.execution_id || !sameWorkspace(r, self, dirOf) || r.state === 'not_delivered' || !known.has(r.execution_id)) continue
    const start = r.window_start
    if (start === undefined) continue
    const closed = r.after_at
    if (closed === undefined && !running.has(r.execution_id)) continue
    if (start <= end && (closed ?? '9999') >= from) out.push(r.dispatch_id)
  }
  return out
}

/** 回执质量（优先级：重叠 > 补拍 > 后快照失败 > 无快照 > 正常；前快照失败的行没有可比快照，记无快照）。 */
export function qualityOf(row: WorkspaceSnapshotRecord, overlapping: boolean): SnapshotQuality {
  if (overlapping) return 'overlap'
  if (row.state === 'late') return 'late'
  if (row.state === 'failed') return row.failure?.phase === 'before' ? 'none' : 'failed'
  if (row.state === 'skipped_not_git') return 'none'
  return 'ok'
}
