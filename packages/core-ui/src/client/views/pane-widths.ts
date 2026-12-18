/**
 * BUG-20261004006 — 任务工作面三栏宽度：左栏（任务列表）与右栏（活动 / 轨迹副栏）可拖动，会话占剩余宽度。
 * 默认宽度按 v2.0（左 258px、右 310px，BUG-20260927006 / F009 FR-007）；三栏各有最小宽度。
 * 纯函数，node 单测覆盖；视图只负责测量容器、渲染分隔线与读写本机记忆。
 * @module @qiaozhi/orkest-core-ui/client/views/pane-widths
 */

export interface PaneWidths {
  readonly left: number
  readonly right: number
}

export const DEFAULT_WIDTHS: PaneWidths = { left: 258, right: 310 }
export const MIN_WIDTHS = { left: 200, center: 480, right: 260 } as const

/** 本机记忆的键（每个浏览器各一份；读写失败按默认宽度处理）。 */
export const WIDTHS_STORAGE_KEY = 'orkest.paneWidths.v1'

/** 键盘调整的步长。 */
export const KEY_STEP = 16

/**
 * 拖动左分隔线：左栏 = 原宽 + 位移，夹在 [左栏最小, 容器 − 右栏 − 会话最小]。
 * @param total - 工作面容器宽度。
 * @param rightShown - 右栏当前占位的宽度（折叠 / 不显示时为 0）。
 */
export function dragLeft(widths: PaneWidths, dx: number, total: number, rightShown: number): PaneWidths {
  const max = Math.max(MIN_WIDTHS.left, total - rightShown - MIN_WIDTHS.center)
  return { ...widths, left: clamp(Math.round(widths.left + dx), MIN_WIDTHS.left, max) }
}

/** 拖动右分隔线：向左拖（dx < 0）加宽右栏，夹在 [右栏最小, 容器 − 左栏 − 会话最小]。 */
export function dragRight(widths: PaneWidths, dx: number, total: number, leftShown: number): PaneWidths {
  const max = Math.max(MIN_WIDTHS.right, total - leftShown - MIN_WIDTHS.center)
  return { ...widths, right: clamp(Math.round(widths.right - dx), MIN_WIDTHS.right, max) }
}

/**
 * 实际渲染宽度：容器变窄时先压会话，会话到最小宽度后再按两侧各自超出最小值的部分等比压两侧，两侧不低于各自最小。
 * 容器窄到三栏最小宽度之和都放不下时，两侧停在最小，会话低于最小（不出现负宽）。
 * @param rightOpen - 右栏是否显示（不显示时只算左栏）。
 */
export function effectiveWidths(desired: PaneWidths, total: number, rightOpen: boolean): PaneWidths {
  const left = Math.max(MIN_WIDTHS.left, desired.left)
  const right = rightOpen ? Math.max(MIN_WIDTHS.right, desired.right) : 0
  const deficit = MIN_WIDTHS.center - (total - left - right)
  if (deficit <= 0) return { left, right: rightOpen ? right : desired.right }
  const leftSpare = left - MIN_WIDTHS.left
  const rightSpare = rightOpen ? right - MIN_WIDTHS.right : 0
  const spare = leftSpare + rightSpare
  if (spare <= 0) return { left, right: rightOpen ? right : desired.right }
  const take = Math.min(deficit, spare)
  const leftCut = Math.round((take * leftSpare) / spare)
  return { left: left - leftCut, right: rightOpen ? right - (take - leftCut) : desired.right }
}

/** 读本机记忆：结构不对、非数字或低于最小宽度的值一律退回默认。 */
export function parseStoredWidths(raw: string | null | undefined): PaneWidths {
  if (raw === null || raw === undefined) return DEFAULT_WIDTHS
  try {
    const v = JSON.parse(raw) as { left?: unknown; right?: unknown }
    const ok = (n: unknown, min: number): n is number => typeof n === 'number' && Number.isFinite(n) && n >= min
    return { left: ok(v.left, MIN_WIDTHS.left) ? Math.round(v.left) : DEFAULT_WIDTHS.left, right: ok(v.right, MIN_WIDTHS.right) ? Math.round(v.right) : DEFAULT_WIDTHS.right }
  } catch {
    return DEFAULT_WIDTHS
  }
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(Math.max(n, min), max)
}
