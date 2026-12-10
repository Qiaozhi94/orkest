/**
 * F040 UX-001 —— 深度子菜单「不准？」的文案与菜单项判定（纯函数，`.tsx` 与单测共用）。
 * @module @qiaozhi/orkest-core-ui/client/views/combo-picker/effort-refresh-copy
 */
import { executorNameOf } from './combo-picker-model.ts'
import type { PickerExecutor, PickerModel, PickerTree } from './combo-picker-model.ts'

/** 菜单里的那一项。 */
export const EFFORT_REFRESH_ITEM = '不准？'

/** 「不准？」项的 id 后缀（选中它打开提示，不当组合交回）。 */
export const REFRESH_SUFFIX = '#refresh'

/** 提示里的解释（一句；不显示读取时间，用户 2026-10-18）。 */
export function effortRefreshExplain(executorName: string): string {
  return `档位是第一次用这个模型时从 ${executorName} 读来存下的；${executorName} 升级后可能有变化。`
}

/** 提示打开时针对的模型。 */
export interface EffortRefreshTarget {
  readonly key: string
  readonly executorId: string
  readonly executorName: string
  readonly model: string
}

/** 该模型的子菜单要不要「不准？」：有深度子菜单、执行器深度目录可重读、调用方给了重读入口（数据驱动，不按执行器名判断）。 */
export function refreshIdOf(model: PickerModel, enabled: boolean): string | undefined {
  return enabled && model.submenu && !model.disabled && model.effortsRefreshable ? `${model.key}${REFRESH_SUFFIX}` : undefined
}

/** 选中的菜单 id 若是「不准？」，返回对应模型。 */
export function refreshTargetOf(tree: PickerTree, executors: readonly PickerExecutor[], id: string): EffortRefreshTarget | undefined {
  if (!id.endsWith(REFRESH_SUFFIX)) return undefined
  const key = id.slice(0, -REFRESH_SUFFIX.length)
  for (const g of tree.groups) for (const m of g.models) if (m.key === key) return { key, executorId: m.executorId, executorName: executorNameOf(m.executorId, executors), model: m.model }
  return undefined
}
