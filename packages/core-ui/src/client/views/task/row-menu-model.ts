/**
 * F033 T027（`FR-009`、`UX-002`，D-020）—— 任务行菜单的条目模型。
 *
 * 顺序按基线（`ui-reference/orkest-baseline/assets/app.js` 行菜单）：置顶 / 打标签… / 重命名 / 归档 ┃ 删除…（危险样式）。
 * F038（FR-002）：收藏下线，行菜单不再有「收藏」项，只留「置顶」唯一标记。
 * 本 Feature 实现置顶与重命名；打标签 / 删除保留位置、置灰并写明归属，点击零请求（用户裁决 2026-09-28）。
 * F011 T028：「归档…」开放（先停再关确认框），已归档的任务给「恢复」；删除维持原样（基线偏差 ④）。
 * @module @qiaozhi/orkest-core-ui/client/views/task/row-menu-model
 */
import type { TaskListRow } from '@qiaozhi/orkest-core-service/types'

import { pinnedToggleOf } from '../rail/task-rail-model.ts'

export type RowMenuAction = 'pinned' | 'tag' | 'rename' | 'archive' | 'delete'

export interface RowMenuEntry {
  readonly id: RowMenuAction
  readonly label: string
  /** 置灰项的归属说明（UX-002：写明归属，不隐藏）。 */
  readonly disabledReason?: string
  readonly danger?: boolean
  /** 在它之前画分隔线。 */
  readonly separatorBefore?: boolean
}

/** 置灰项的归属文案（design「A 组：行菜单」）。 */
export const ROW_MENU_GREYED: Readonly<Record<'tag' | 'delete', string>> = {
  // F013 T026（UX-005）：标签后移到 v0.2（用户 2026-11-06），与运行时页等处的「后续版本开放」同一用语；不写版本号。
  tag: '后续版本开放',
  delete: '暂不支持删除',
}

export function rowMenuOf(row: TaskListRow): readonly RowMenuEntry[] {
  return [
    { id: 'pinned', label: pinnedToggleOf(row).label },
    { id: 'tag', label: '打标签…', disabledReason: ROW_MENU_GREYED.tag },
    { id: 'rename', label: '重命名' },
    { id: 'archive', label: row.lifecycle === 'archived' ? '恢复' : '归档…' },
    { id: 'delete', label: '删除…', disabledReason: ROW_MENU_GREYED.delete, danger: true, separatorBefore: true },
  ]
}
