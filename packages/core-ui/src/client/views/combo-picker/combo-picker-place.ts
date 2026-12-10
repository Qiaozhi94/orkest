/**
 * BUG-20261027001 —— 组合菜单的过滤框与列表怎么摆（纯函数）：dsh `Menu` 下方放不下时不会翻到上方、只把列表夹回视口，
 * 于是压住过滤框（会话面新建页的触发键在视口中部偏下，必然触发）。这里在打开时定：
 *
 * - 朝哪边开：首选一侧够放 {@link LIST_ROOM} 就用它，否则用空间更大的一侧；
 * - 过滤框放哪：贴在触发键朝菜单的一侧，按菜单 `align` 对齐（`end` 右对齐触发键），宽 {@link FILTER_BOX_WIDTH}，夹在视口内；
 *   列表经 `getAnchorRect` 贴着过滤框展开、最小宽度同过滤框，两块对齐成一个整体。
 * @module @qiaozhi/orkest-core-ui/client/views/combo-picker/combo-picker-place
 */

/** 过滤框高度（px）。 */
export const FILTER_BOX_HEIGHT = 32
/** 过滤框与列表的宽度（px）。 */
export const FILTER_BOX_WIDTH = 280
/** 触发键、过滤框、列表之间的间隙（px）。 */
export const GAP = 4
/** 距视口边的最小留白（px，同 dsh Menu 的 MARGIN）。 */
export const VIEWPORT_MARGIN = 12
/** 列表大概要的高度（px）：有上限的行数（`combo-picker-view.ts`）约十几行。首选一侧不足这么多就看另一侧。 */
export const LIST_ROOM = 360

export interface Rect { readonly left: number; readonly right: number; readonly top: number; readonly bottom: number }
export type Side = 'top' | 'bottom'

/** 打开方向：首选一侧放得下列表就用它，否则取空间更大的一侧。 */
export function sideFor(trigger: Rect, preferred: Side, viewportHeight: number): Side {
  const used = GAP + FILTER_BOX_HEIGHT + GAP
  const below = viewportHeight - trigger.bottom - used - VIEWPORT_MARGIN
  const above = trigger.top - used - VIEWPORT_MARGIN
  const room = preferred === 'bottom' ? below : above
  if (room >= LIST_ROOM) return preferred
  const other = preferred === 'bottom' ? above : below
  return other > room ? (preferred === 'bottom' ? 'top' : 'bottom') : preferred
}

/** 过滤框的位置与宽度：贴在触发键朝菜单的一侧，按 `align` 对齐，水平方向夹在视口内。 */
export function filterBoxPlace(trigger: Rect, side: Side, align: 'start' | 'end', viewportWidth: number): { readonly left: number; readonly top: number; readonly width: number } {
  const width = Math.min(FILTER_BOX_WIDTH, viewportWidth - 2 * VIEWPORT_MARGIN)
  const raw = align === 'end' ? trigger.right - width : trigger.left
  const left = Math.min(Math.max(raw, VIEWPORT_MARGIN), viewportWidth - width - VIEWPORT_MARGIN)
  const top = side === 'top' ? trigger.top - GAP - FILTER_BOX_HEIGHT : trigger.bottom + GAP
  return { left, top, width }
}

/** 列表最小宽度同过滤框（dsh Menu 的 `listClassName` 挂这个类）。 */
export const COMBO_LIST_CLASS = 'orkest-combo-list'
export const COMBO_LIST_CSS = `.${COMBO_LIST_CLASS} { min-width: ${String(FILTER_BOX_WIDTH)}px; box-sizing: border-box; }`
