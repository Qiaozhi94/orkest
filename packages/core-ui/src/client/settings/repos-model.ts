/**
 * F013 T021（`FR-006`、`UX-004`；design §2 / §6「代码仓」；文档检视 F013-DOC-014）——「代码仓」设置页的纯模型。
 *
 * 只读：按项目分组列出代码仓（名称、路径、用途、状态）；管理在项目设置里。行点击跳到该项目的设置 tab，与竖栏同口径：
 * `close()` → `projectFocus.set({ projectId, tab: 'settings' })` → `surfaceState.set('projects')` → `selectPanel(ORKEST_PANEL_KEY)`。
 * 这一页不编辑任何配置命名空间，随 Core 的项目服务在而注册（不走 `whileServed`）。只算数据，不渲染。
 * @module @qiaozhi/orkest-core-ui/client/settings/repos-model
 */
import type { ProjectRepoView } from '@qiaozhi/orkest-core-service/types'

import type { ProjectFocusTarget } from '../surface-state.ts'

export const REPOS_SECTION = { id: 'orkest-repos', order: 32, label: '代码仓' } as const

export const REPOS_COPY = {
  name: '名称',
  path: '路径',
  purpose: '用途',
  status: '状态',
  primary: '主目录',
  reference: '参考仓',
  available: '可访问',
  missing: '路径不存在',
  archived: '已归档',
  footer: '代码仓在项目设置里管理',
  empty: '还没有项目',
  goProjects: '去项目',
  loading: '正在读取…',
  unavailable: '项目服务没有在运行，暂时读不到代码仓',
} as const

export interface RepoRow {
  readonly repoId: string
  readonly name: string
  readonly path: string
  readonly purpose: string
  readonly status: string
  readonly missing: boolean
}

export interface RepoGroup {
  readonly projectId: string
  readonly title: string
  readonly archived: boolean
  readonly repos: readonly RepoRow[]
}

/** 按项目分组（保持服务端排序：项目名、主目录在前、名称）；归档项目照样列出并注明。 */
export function repoGroupsOf(rows: readonly ProjectRepoView[]): readonly RepoGroup[] {
  const groups = new Map<string, { projectId: string; title: string; archived: boolean; repos: RepoRow[] }>()
  for (const r of rows) {
    let g = groups.get(r.project_id)
    if (g === undefined) { g = { projectId: r.project_id, title: r.project_title, archived: r.project_state === 'archived', repos: [] }; groups.set(r.project_id, g) }
    g.repos.push({
      repoId: r.repo_id, name: r.display_name, path: r.resolved_path,
      purpose: r.role === 'primary' ? REPOS_COPY.primary : REPOS_COPY.reference,
      status: r.status === 'available' ? REPOS_COPY.available : REPOS_COPY.missing, missing: r.status !== 'available',
    })
  }
  return [...groups.values()]
}

export interface ProjectJumpDeps {
  readonly close?: () => void
  readonly focus: { set(next: ProjectFocusTarget | undefined): void }
  readonly surface: { set(next: 'projects'): void }
  readonly selectPanel: () => void
}

/** 跳到项目面：给了项目就落到它的设置 tab；没给（空态「去项目」）只打开项目面。顺序见模块说明（DOC-014）。 */
export function jumpToProject(deps: ProjectJumpDeps, projectId: string | undefined): void {
  deps.close?.()
  if (projectId !== undefined) deps.focus.set({ projectId, tab: 'settings' })
  deps.surface.set('projects')
  deps.selectPanel()
}
