/**
 * F015 T022（FR-006 / US-004 / AC-008）—— 用户从变更清单「登记为产出」（design §4 `artifactRegisterFromChange`）。
 *
 * - 执行须属于给定任务、path 须在该执行的变更清单里且不是删除项（先在插件侧挡住，清单外的路径不进 Core 的读接口）；
 * - 路径一律**相对工作区**（与成员声明、`readFile`、Artifact 身份、幂等键、`OutputRef.source_path` 同一基准，F015-CODE-002）：
 *   工作区是仓库子目录时，工作区外的改动以 `../` 开头并带 `outsideWorkspace`——列出、可看差异，但**不登记为产出**（`outside_workspace`）；
 *   Core 的 `readFile` 再按「后快照树里的普通文件」把关，拒绝原样返回。
 * - 内容只取自后快照树，不读工作区；回执 `source = user_registered`，质量按变更集派生后冻结（重叠 > 补拍 > 正常），
 *   前 / 后树 id 取自变更集（不依赖成员声明）。
 * - 与成员声明同一队列、同一幂等键：重复登记返回同一条；成员已声明过的直接返回那条。
 * - 被拒不写「未登记」台账（那是成员声明的确定性失败记录）：原因当场还给用户。
 */
import type { SnapshotQuality, WorkspaceChangedFile, WorkspaceChangeSet, WorkspaceReadRejection } from '@qiaozhi/orkest-contracts'

import { storeSnapshotContent } from './content.ts'
import type { ArtifactRuntime } from './ports.ts'
import { registerRevision } from './revisions.ts'
import type { RevisionRecord, UnregisteredReason } from './schema.ts'

/** 用户登记独有的拒绝：工作区外的文件（产出只认工作区内的文件）。 */
export type RegisterFromChangeRejection = WorkspaceReadRejection['code'] | UnregisteredReason | 'outside_workspace'

export type RegisterFromChangeResult =
  | { readonly ok: true; readonly created: boolean; readonly revision: RevisionRecord }
  | { readonly ok: false; readonly code: RegisterFromChangeRejection; readonly message: string }

function rejection(code: RegisterFromChangeRejection, message: string): RegisterFromChangeResult {
  return { ok: false, code, message }
}

/** 工作区外：路径以 `../` 开头（工作区相对的基准下只有工作区外会这样），或清单项带 `outsideWorkspace`。 */
export function isOutsideWorkspace(path: string, file?: Pick<WorkspaceChangedFile, 'outsideWorkspace'>): boolean {
  return file?.outsideWorkspace === true || path === '..' || path.startsWith('../')
}

export const OUTSIDE_WORKSPACE_MESSAGE = '工作区外的文件不登记为产出'

function qualityOf(set: WorkspaceChangeSet): SnapshotQuality {
  if (set.overlaps.length > 0) return 'overlap'
  if (set.late || set.state === 'late') return 'late'
  return 'ok'
}

export async function registerFromChange(
  rt: ArtifactRuntime, executionId: string, path: string, opts: { readonly taskId: string; readonly title?: string },
): Promise<RegisterFromChangeResult> {
  const sets = await rt.workspace.listChangeSets(opts.taskId)
  if (!Array.isArray(sets)) {
    const r = sets as WorkspaceReadRejection
    return rejection(r.code, r.message)
  }
  const set = (sets as readonly WorkspaceChangeSet[]).find(s => s.execution_id === executionId)
  if (set === undefined) return rejection('execution_not_found', `执行 ${executionId} 不属于任务 ${opts.taskId}`)
  const file = set.files.find(f => f.path === path)
  if (isOutsideWorkspace(path, file)) return rejection('outside_workspace', `${OUTSIDE_WORKSPACE_MESSAGE}：${path}（执行 ${executionId}）`)
  if (file === undefined || file.status === 'deleted') return rejection('path_not_in_change_set', `${path} 不在执行 ${executionId} 的变更清单里（或已被删除）`)
  // 取差基线取自变更集自带的前 / 后树 id（F015-CODE-015）：手工登记的执行常常没有成员声明，不在 listDeclaredOutputs 里。
  const outcome = await registerRevision(rt, {
    taskId: opts.taskId, executionId, dispatchId: set.dispatch_id, path, ...(opts.title === undefined ? {} : { title: opts.title }),
    source: 'user_registered', contentOrigin: 'snapshot', quality: qualityOf(set),
    ...(set.before_tree === undefined ? {} : { beforeTree: set.before_tree }), ...(set.after_tree === undefined ? {} : { afterTree: set.after_tree }),
  }, () => storeSnapshotContent(rt, executionId, path), { noteFailures: false })
  switch (outcome.kind) {
    case 'registered': return { ok: true, created: outcome.created, revision: outcome.revision }
    case 'unregistered': return rejection(outcome.record.reason, outcome.record.detail ?? outcome.record.reason)
    case 'rejected': return rejection(outcome.failure.readCode ?? outcome.failure.reason, outcome.failure.detail)
    case 'skipped': return rejection('unavailable', outcome.detail)
  }
}
