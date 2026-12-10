/**
 * F038 T011（`FR-002` / `FR-004`；design §2 / §6）—— 任务面左栏的纯模型：分节（置顶 / 任务）、两种排序、归档过滤。
 * 置顶是唯一标记（「收藏」下线）；正常视图不列已归档，归档视图只列已归档并给标题计数与空态。只算数据，不渲染。
 * @module @qiaozhi/orkest-core-ui/client/views/rail/task-rail-model
 */
import type { TaskListRow } from '@qiaozhi/orkest-core-service/types'

import { PROJECT_SECTION_COPY, projectSectionsOf } from './project-sections.ts'
import { sortRailRows } from './rail-view-state.ts'
import type { RailSort } from './rail-view-state.ts'

export type TaskRailSectionKey = 'pinned' | 'tasks' | `project:${string}`

export interface TaskRailSection {
  readonly key: TaskRailSectionKey
  readonly title: string
  readonly rows: readonly TaskListRow[]
  /** 空节说明（空节时给；非空缺省）。 */
  readonly empty?: string
}

export interface TaskRailModel {
  /** 归档视图的视图行标题（如「归档任务 · N」；「← 返回」由视图行按钮给，不重复）；正常视图缺省。 */
  readonly archiveHeader?: string
  readonly sections: readonly TaskRailSection[]
}

export const TASK_RAIL_COPY = {
  pinned: '置顶',
  tasks: '任务',
  pinnedEmpty: '暂无置顶任务',
  tasksEmpty: '暂无任务',
  archiveEmpty: '暂无归档任务',
  archiveHeader: (n: number): string => `归档任务 · ${n}`,
} as const

/** 按当前排序排任务（复用共用的 `sortRailRows`；`TaskListRow` 的稳定键是 `taskId`）。 */
function sortTasks(rows: readonly TaskListRow[], sort: RailSort): readonly TaskListRow[] {
  const wrapped = rows.map(row => ({ key: row.taskId, lastActivityAt: row.lastActivityAt, createdAt: row.createdAt, row }))
  return sortRailRows(wrapped, sort).map(w => w.row)
}

/** F012 `FR-009`：没有任何项目分节时与原来一样是「任务」节；有分节时其余行进「未归属项目」，空的不出。 */
function groupedTasks(rows: readonly TaskListRow[]): readonly TaskRailSection[] {
  const { sections, rest } = projectSectionsOf(rows)
  if (sections.length === 0) return [{ key: 'tasks', title: TASK_RAIL_COPY.tasks, rows, ...(rows.length === 0 ? { empty: TASK_RAIL_COPY.tasksEmpty } : {}) }]
  return [
    ...sections.map((s): TaskRailSection => ({ key: `project:${s.projectId}`, title: s.title, rows: s.rows })),
    ...(rest.length === 0 ? [] : [{ key: 'tasks' as const, title: PROJECT_SECTION_COPY.unassigned, rows: rest }]),
  ]
}

/** 任务面左栏模型：正常视图「置顶 / 任务」两节；归档视图单节 + 标题计数（AC-004 的创建时间排序由 `sortRailRows` 保证）。 */
export function taskRailModel(rows: readonly TaskListRow[], view: { readonly sort: RailSort; readonly archived: boolean }): TaskRailModel {
  const visible = rows.filter(r => (r.lifecycle === 'archived') === view.archived)
  const sorted = sortTasks(visible, view.sort)
  if (view.archived) {
    return {
      archiveHeader: TASK_RAIL_COPY.archiveHeader(sorted.length),
      sections: [{ key: 'tasks', title: '', rows: sorted, ...(sorted.length === 0 ? { empty: TASK_RAIL_COPY.archiveEmpty } : {}) }],
    }
  }
  const pinned = sorted.filter(r => r.pinned)
  const rest = sorted.filter(r => !r.pinned)
  return {
    sections: [
      { key: 'pinned', title: TASK_RAIL_COPY.pinned, rows: pinned, ...(pinned.length === 0 ? { empty: TASK_RAIL_COPY.pinnedEmpty } : {}) },
      ...groupedTasks(rest),
    ],
  }
}

/** 行菜单里的置顶切换：文案与要写入的标记（收藏已下线，行菜单只此一项标记）。 */
export function pinnedToggleOf(row: Pick<TaskListRow, 'pinned'>): { readonly label: string; readonly flags: { readonly pinned: boolean } } {
  return row.pinned ? { label: '取消置顶', flags: { pinned: false } } : { label: '置顶', flags: { pinned: true } }
}
