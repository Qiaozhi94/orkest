/**
 * F015 T031 — 交付件结算（spec FR-006 / TR-001；design §5「交付件结算」）。在执行终态出口的第二段调用（已等完受理）：
 *
 * 1. 取有效声明（该执行全部 handoff 调用的并集，`effectiveDeclaredOutputs`）；
 * 2. 后快照树里是普通文件（100644 / 100755）→ `snapshot`（记 blob）；符号链接 → 拒；子树 → 目录；
 * 3. 不在树里（被忽略、无仓库、后快照失败）→ 当场读盘落存（`captureDeclared`，读时重做全部校验）→ `capture`；
 * 4. 每条结果冻结回执质量（快照来源按执行窗口，读盘来源按 [ended_at, captured_at] 判重叠）。
 */
import { realpath } from 'node:fs/promises'

import type { DeclaredResult } from '@qiaozhi/orkest-contracts'
import type { WorkspaceSnapshotRecord } from '@qiaozhi/orkest-core-domain'
import type { CoreStore } from '@qiaozhi/orkest-core-storage'

import { effectiveDeclaredOutputs } from './handoff-outputs.ts'
import type { RepoRef, SnapshotBackend } from './workspace-backend.ts'
import { captureDeclared, MAX_DECLARED_OUTPUT_BYTES } from './workspace-capture.ts'
import type { AttachmentsLike } from './workspace-capture.ts'
import { overlapsOf, qualityOf } from './workspace-overlap.ts'
import { workspaceOfDispatch } from './dispatch-workspace.ts'

export interface DeclaredSettlerDeps {
  readonly store: CoreStore
  readonly now: () => string
  readonly fallbackWorkspace: string
  readonly backend: () => SnapshotBackend | undefined
  /** dsh `attachments`（可选 inject）：不在时读盘来源记 `store_unavailable`。 */
  readonly attachments: () => AttachmentsLike | undefined
  readonly maxBytes?: number
}

const REGULAR_FILE = new Set(['100644', '100755'])

/** 工作区相对路径 → 仓库相对路径（树里的路径）。 */
function treePathOf(repo: RepoRef, path: string): string {
  return repo.workdirRel === '' ? path : `${repo.workdirRel}/${path}`
}

export function createDeclaredSettler(deps: DeclaredSettlerDeps): (row: WorkspaceSnapshotRecord, repo: RepoRef | undefined) => Promise<readonly DeclaredResult[]> {
  return async (row, repo) => {
    const declared = effectiveDeclaredOutputs(deps.store.list('handoff_suggestions'), row.execution_id)
    if (declared.length === 0) return []
    const backend = deps.backend()
    const rows = deps.store.list('workspace_snapshots')
    const executions = deps.store.list('executions')
    const dirOf = (r: Pick<WorkspaceSnapshotRecord, 'dispatch_id'>): string => workspaceOfDispatch(deps, deps.store.get('dispatches', r.dispatch_id) ?? {})
    const windowOverlaps = overlapsOf(rows, executions, row, row.window_start, row.after_at, dirOf).length > 0
    const endedAt = deps.store.get('executions', row.execution_id)?.ended_at ?? row.after_at
    const workspace = dirOf(row)
    const workspaceReal = await realpath(workspace).catch(() => workspace)
    const out: DeclaredResult[] = []
    for (const o of declared) {
      const base = { path: o.path, ...(o.title === undefined ? {} : { title: o.title }) }
      const entry = backend !== undefined && repo !== undefined && row.after_tree !== undefined
        ? await backend.treeEntry(repo, row.after_tree, treePathOf(repo, o.path)).catch(() => undefined)
        : undefined
      if (entry !== undefined && REGULAR_FILE.has(entry.mode)) {
        out.push({ ...base, origin: 'snapshot', blob: entry.blob, quality: qualityOf(row, windowOverlaps) })
        continue
      }
      if (entry?.mode === '120000') { out.push({ ...base, rejected: 'symlink' }); continue }
      if (entry?.mode === '040000') { out.push({ ...base, rejected: 'is_directory' }); continue }
      const captured = await captureDeclared(workspaceReal, o.path, deps.attachments(), deps.maxBytes ?? MAX_DECLARED_OUTPUT_BYTES)
      if (!captured.ok) { out.push({ ...base, rejected: captured.rejected }); continue }
      const capturedAt = deps.now()
      const captureOverlaps = overlapsOf(rows, executions, row, endedAt, capturedAt, dirOf).length > 0
      out.push({ ...base, origin: 'capture', capture_ref: captured.ref, captured_at: capturedAt, quality: qualityOf(row, captureOverlaps || windowOverlaps) })
    }
    return out
  }
}
