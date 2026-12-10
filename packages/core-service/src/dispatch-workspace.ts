/**
 * F012（`FR-007`，静默失效 #48）—— 派工的工作目录只有这一个解析入口。
 *
 * `workspace_path` 在目录来自项目或草稿目录（F043）时写；历史派工与无项目旧工作的派工没有它，回退到全局工作目录。
 * 按派工取目录的地方不得直接读 `fallbackWorkspace`（`tests/project-workspace-registry.test.ts` 用 AST 守）。
 */
import type { Dispatch, WorkspaceSnapshotRecord } from '@qiaozhi/orkest-core-domain'
import type { CoreStore } from '@qiaozhi/orkest-core-storage'

import { recordedOrLegacyOf } from './scratch-workspace.ts'
import type { RepoRef } from './workspace-backend.ts'

export function workspaceOfDispatch(deps: { readonly fallbackWorkspace: string }, d: Pick<Dispatch, 'workspace_path'>): string {
  return d.workspace_path ?? deps.fallbackWorkspace
}

/**
 * 任务的工作目录（规则面板等非派工入口用，F043 FR-009 与交付同一口径）：项目主目录（解析不出回退全局，沿用 F012）；
 * 无项目任务取草稿目录记录，旧工作取全局目录，草稿目录还没建（待创建）→ undefined（规则列表为空）；不传任务 → 全局。
 * 它不用于执行：执行解析不出主目录要显式失败（`delivery-workspace.ts`）。
 */
export function workspaceOfTask(deps: { readonly store: Pick<CoreStore, 'get' | 'list'>; readonly fallbackWorkspace: string }, taskId: string | undefined): string | undefined {
  if (taskId === undefined) return deps.fallbackWorkspace
  const projectId = deps.store.get('tasks', taskId)?.project_id
  if (projectId !== undefined) {
    // F012：项目主目录；解析不出时沿用 F012 的全局回退（规则面板只读，执行另走显式失败，见 delivery-workspace.ts）。
    const primary = deps.store.list('repo_refs').find(r => r.project_id === projectId && r.role === 'primary' && r.removed_at === undefined)
    return primary?.resolved_path ?? deps.fallbackWorkspace
  }
  // F043（#51，F043-CODE-006）：无项目任务与交付同一判定——已记录取草稿目录、旧工作取全局目录、待创建没有规则（undefined）。
  return recordedOrLegacyOf(deps, { kind: 'task', id: taskId })?.path
}

/** `handoff` 受理的目录：受理方的全局目录是可选的（缺省只做形状校验）。 */
export function declaredRootOf(deps: { readonly fallbackWorkspace?: string }, d: Pick<Dispatch, 'workspace_path'>): string | undefined {
  return d.workspace_path ?? deps.fallbackWorkspace
}

/** 快照行 → 仓库引用。行里不存路径，目录取行所属派工的记录（派工是目录的唯一真相）；派工读不到时回退全局。 */
export function repoRefOfRow(deps: { readonly store: Pick<CoreStore, 'get'>; readonly fallbackWorkspace: string }, row: Pick<WorkspaceSnapshotRecord, 'dispatch_id' | 'repo_key' | 'workdir_rel'>): RepoRef {
  return { repoKey: row.repo_key ?? '', workdirRel: row.workdir_rel ?? '', workspace: workspaceOfDispatch(deps, deps.store.get('dispatches', row.dispatch_id) ?? {}) }
}
