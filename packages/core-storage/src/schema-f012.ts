/**
 * F012 的两张新表与既有表上的 optional 追加（design §3；DR-001 / DR-002 / DR-003 / DR-008 / DR-009）。
 * 既有表的追加全部 optional、历史记录不回填（静默失效 #2 / #7）。单列一个文件是为守 `schema.ts` 的行数上限。
 */
import { PROJECT_STATES, REPO_ROLES } from '@qiaozhi/orkest-core-domain'
import { z } from 'zod'

const id = z.string().min(1)
const at = z.string().min(1)
const path = z.string().min(1)

export const projects = z.object({
  project_id: id, title: z.string().min(1), description: z.string().optional(), state: z.enum(PROJECT_STATES), created_at: at, updated_at: at,
  // F042 DR-002：optional（#2）；只要求非空，合法性在写入时判（RGI 集合随引擎的 Unicode 版本变，读时不再判）
  icon: z.string().min(1).optional(),
  deleted_at: at.optional(),
})

export const repoRefs = z.object({
  repo_id: id, project_id: id, role: z.enum(REPO_ROLES), resolved_path: path, display_name: z.string().min(1), created_at: at, updated_at: at, removed_at: at.optional(),
})

export const F012_DISPATCH_FIELDS = {
  workspace_path: path.optional(), reference_repo_ids: z.array(id).readonly().optional(),
}

/** 创建时的项目：重试比对用它，不比任务当前值（改项目之后原请求重试不误判冲突）。 */
export const F012_IDEMPOTENCY_FIELDS = { project_id: id.optional() }

/** 工作树根：供重叠判定区分同仓库的不同 worktree。 */
export const F012_SNAPSHOT_FIELDS = { worktree_root: path.optional() }
