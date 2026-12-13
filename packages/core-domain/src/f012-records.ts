/**
 * F012 — 项目工作面的记录（spec `DR-001` / `DR-002` / `DR-003`；design §3）。
 *
 * 新表 `projects` / `repo_refs` 的唯一写者是 `ProjectService`，写入只经 `CoreStore.put`（#11）。
 * `Dispatch` 上的追加全部 optional、历史派工不回填（#2 / #7）。
 */

export const PROJECT_STATES = ['active', 'archived'] as const
export type ProjectState = (typeof PROJECT_STATES)[number]

export interface Project {
  readonly project_id: string
  readonly title: string
  readonly description?: string
  /** F042（`DR-002`）：可选 emoji 图标（`isProjectIcon` 判定）；没有时字段缺省，不存空串，旧记录不回填。 */
  readonly icon?: string
  readonly deleted_at?: string
  readonly state: ProjectState
  readonly created_at: string
  readonly updated_at: string
}

export const REPO_ROLES = ['primary', 'reference'] as const
export type RepoRole = (typeof REPO_ROLES)[number]

/** 项目引用的代码仓。每个项目恰好一个未移除的 `primary`；`CoreStore` 没有删除，移除只写 `removed_at`，历史派工仍能显示当时给过的参考仓。 */
export interface RepoRef {
  readonly repo_id: string
  readonly project_id: string
  readonly role: RepoRole
  /** 解析软链、worktree 后的真实路径。主目录可在 FR-003 允许时原地改，参考仓不可改（移除再添加）。 */
  readonly resolved_path: string
  readonly display_name: string
  readonly created_at: string
  readonly updated_at: string
  readonly removed_at?: string
}

export interface DispatchF012Fields {
  /** 本次派工的工作目录（真实路径）。只有目录来自项目时写，在解析后立刻写，早于装配、前快照与 `handing_off`（DR-004）；缺省 = 全局工作目录。 */
  readonly workspace_path?: string
  /** 本次交付时项目的参考仓（含当时不可访问的）；「这次给了它什么」据此显示，含后来移除的。 */
  readonly reference_repo_ids?: readonly string[]
}
