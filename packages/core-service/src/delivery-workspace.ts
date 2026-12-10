/**
 * F012（`FR-005` / `FR-006`，静默失效 #48）—— 一次交付的工作目录。
 *
 * - 新开会话：按作用域的项目（#58 `projectIdOfScope`：有效任务的项目，独立会话取会话自己的项目，F053）取主目录；无项目的目录由 F043 的草稿解析决定（`scratch-workspace.ts` / `delivery-scope.ts`），
 *   旧工作没有记录、运行时回退全局目录（`workspaceOfDispatch`）。
 * - 任务带 `project_id` 而解析不出主目录：显式失败，绝不静默退回启动目录（F012-DOC-012）。
 * - 目录检查在队列外做（`queue.ts`：挂死的网络盘不能堵住所有发送），结果带进队列；写入和状态复核留在队列内。
 */
import { projectIdOfScope, referenceReposRefIdOf } from '@qiaozhi/orkest-core-domain'
import type { Dispatch, RepoRef } from '@qiaozhi/orkest-core-domain'
import type { CoreStore } from '@qiaozhi/orkest-core-storage'

import { directoryAvailable } from './project-paths.ts'

type Reader = Pick<CoreStore, 'get' | 'list'>

const PROJECT_RECORD_UNREADABLE = '项目记录不可读，没有交给执行器；请到项目面检查这个项目'

export type ProjectWorkspace =
  | { readonly kind: 'none' }
  | { readonly kind: 'project'; readonly path: string; readonly referenceRepoIds: readonly string[] }
  | { readonly kind: 'unavailable'; readonly detail: string }

/** F053（#58）：记录所在作用域的项目 id——core-service 里按作用域取项目一律经这里。 */
export function scopeProjectIdOf(store: Reader, x: Pick<Dispatch, 'room_id'>): string | undefined {
  return projectIdOfScope(x, { rooms: store.list('rooms'), roomOf: id => store.get('rooms', id), taskOf: id => store.get('tasks', id) })
}

/** 只读解析：作用域当前的项目主目录与参考仓。不查文件系统。 */
export function projectWorkspaceOf(store: Reader, d: Pick<Dispatch, 'room_id'>): ProjectWorkspace {
  const projectId = scopeProjectIdOf(store, d)
  if (projectId === undefined) return { kind: 'none' }
  if (store.get('projects', projectId) === undefined) return { kind: 'unavailable', detail: PROJECT_RECORD_UNREADABLE }
  const repos = store.list('repo_refs').filter(r => r.project_id === projectId && r.removed_at === undefined)
  const primary = repos.find(r => r.role === 'primary')
  if (primary === undefined) return { kind: 'unavailable', detail: PROJECT_RECORD_UNREADABLE }
  return { kind: 'project', path: primary.resolved_path, referenceRepoIds: repos.filter(r => r.role === 'reference').map(r => r.repo_id) }
}

/** 队列外：解析并检查目录。续派不查目录——由现有接管路径报错，不改语义。 */
export async function checkDeliveryWorkspace(store: Reader, d: Pick<Dispatch, 'room_id'>, continuing: boolean): Promise<ProjectWorkspace> {
  const w = projectWorkspaceOf(store, d)
  if (w.kind !== 'project' || continuing) return w
  return (await directoryAvailable(w.path)) ? w : { kind: 'unavailable', detail: `目录不存在或不可访问：${w.path}` }
}

/** F012：派工记录的参考仓行（含后来移除的，历史派工要照实显示）。 */
function referenceRowsOf(store: Pick<Reader, 'get'>, d: Pick<Dispatch, 'reference_repo_ids'>): readonly RepoRef[] {
  return (d.reference_repo_ids ?? []).flatMap(id => { const row = store.get('repo_refs', id); return row === undefined ? [] : [row] })
}

export function referenceReposOf(store: Pick<Reader, 'get'>, d: Pick<Dispatch, 'reference_repo_ids'>): { readonly reference_repos?: string } {
  const rows = referenceRowsOf(store, d)
  return rows.length === 0 ? {} : { reference_repos: referenceReposRefIdOf(rows) }
}

/** 路径不可访问不阻断派工（不是必需来源），写明当前不可访问。 */
export async function referenceReposTextOf(deps: { readonly store: Pick<Reader, 'get'> }, d: Pick<Dispatch, 'reference_repo_ids'>): Promise<string | undefined> {
  const rows = referenceRowsOf(deps.store, d)
  if (rows.length === 0) return undefined
  const lines = await Promise.all(rows.map(async r => `- ${r.display_name}：${r.resolved_path}${await directoryAvailable(r.resolved_path) ? '' : '（当前不可访问）'}`))
  return lines.join('\n')
}
