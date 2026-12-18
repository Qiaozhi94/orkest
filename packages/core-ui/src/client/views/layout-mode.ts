/**
 * F056 T020（`FR-004`, `DR-002`, `AC-005`）—— 净宽驱动的三模式布局解析（标准 / 检视 / 专注）与显式偏好持久化。
 *
 * - 净宽阈值（设计 §6）：`≥ 940px` 支持三栏、`680–939px` 过程改抽屉、`< 680px` 列表与过程互斥抽屉（正文独享全宽，390px 下输入区不再被挤压）。
 * - 自动折叠不回写本地偏好：从 `< 680px` 放宽回 `≥ 940px` 时自动恢复用户显式选择的检视偏好。
 * @module @qiaozhi/orkest-core-ui/client/views/layout-mode
 */

export type LayoutMode = 'standard' | 'inspect' | 'focus'

export interface LayoutPref {
  readonly mode: LayoutMode
  readonly pinned: boolean
  /** 进入专注前保存的上一模式（退出专注时还原）。 */
  readonly previousMode: 'standard' | 'inspect'
}

export interface ResolvedLayout {
  readonly mode: LayoutMode
  readonly showListInline: boolean
  readonly listAsDrawer: boolean
  readonly showSideInline: boolean
  readonly sideAsDrawer: boolean
}

export const LAYOUT_STORAGE_KEY = 'orkest.layoutPref.v1'
export const NET_WIDTH_THREE_COL = 940
export const NET_WIDTH_TWO_COL = 680

export const DEFAULT_LAYOUT_PREF: LayoutPref = {
  mode: 'standard',
  pinned: false,
  previousMode: 'standard',
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>

export function readLayoutPref(storage: StorageLike | undefined): LayoutPref {
  try {
    const raw = storage?.getItem(LAYOUT_STORAGE_KEY)
    if (raw === null || raw === undefined) return DEFAULT_LAYOUT_PREF
    const parsed = JSON.parse(raw) as { mode?: unknown; pinned?: unknown; previousMode?: unknown }
    const mode: LayoutMode = parsed.mode === 'inspect' || parsed.mode === 'focus' || parsed.mode === 'standard' ? parsed.mode : 'standard'
    const pinned = parsed.pinned === true
    const previousMode: 'standard' | 'inspect' = parsed.previousMode === 'inspect' ? 'inspect' : 'standard'
    return { mode, pinned, previousMode }
  } catch {
    return DEFAULT_LAYOUT_PREF
  }
}

export function writeLayoutPref(storage: StorageLike | undefined, pref: LayoutPref): void {
  try {
    storage?.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(pref))
  } catch { /* 存储不可用时仅在当前窗口生效 */ }
}

/** 切换布局模式并维护上一模式（供退出专注恢复）。 */
export function selectLayoutMode(prev: LayoutPref, next: LayoutMode): LayoutPref {
  if (next === 'focus') {
    const remembered: 'standard' | 'inspect' = prev.mode === 'inspect' ? 'inspect' : prev.mode === 'standard' ? 'standard' : prev.previousMode
    return { ...prev, mode: 'focus', previousMode: remembered }
  }
  return { ...prev, mode: next, previousMode: next }
}

/** 退出专注模式：恢复进入专注前的模式（标准或检视）。 */
export function exitFocusMode(prev: LayoutPref): LayoutPref {
  return prev.mode === 'focus' ? { ...prev, mode: prev.previousMode } : prev
}

/** 切换固定过程栏：开启固定时确保处于检视模式。 */
export function togglePinLayout(prev: LayoutPref): LayoutPref {
  const pinned = !prev.pinned
  return pinned && prev.mode === 'standard' ? { mode: 'inspect', pinned: true, previousMode: 'inspect' } : { ...prev, pinned }
}

/**
 * F056-CODE-021：净宽跨过三栏断点（940px）时根据 `pinned` 决定行为：
 * - 已固定（`pinned: true`）：保留 `inspect` 偏好（窄窗改抽屉，放宽回 ≥940px 自动恢复三栏内联）；
 * - 未固定（`pinned: false`）：从 ≥940px 收窄至 <940px 时自动收起临时检视回 `standard`，放宽时不再强行弹回。
 */
export function afterWidthCross(prev: LayoutPref, prevWidth: number, nextWidth: number): LayoutPref {
  if (prevWidth >= NET_WIDTH_THREE_COL && nextWidth > 0 && nextWidth < NET_WIDTH_THREE_COL) {
    if (prev.mode === 'inspect' && !prev.pinned) {
      return { ...prev, mode: 'standard', previousMode: 'standard' }
    }
  }
  return prev
}

/** 按工作面净宽与用户显式偏好解析各栏实际呈现方式。 */
export function resolveLayout(pref: LayoutPref, netWidth: number, hasSideContent: boolean, inDetail = true): ResolvedLayout {
  const effectiveWidth = netWidth > 0 ? netWidth : 1200
  if (pref.mode === 'focus') {
    if (!inDetail) {
      return {
        mode: 'focus',
        showListInline: effectiveWidth >= NET_WIDTH_TWO_COL,
        listAsDrawer: effectiveWidth < NET_WIDTH_TWO_COL,
        showSideInline: false,
        sideAsDrawer: false,
      }
    }
    return { mode: 'focus', showListInline: false, listAsDrawer: false, showSideInline: false, sideAsDrawer: false }
  }
  const wantSide = hasSideContent && pref.mode === 'inspect'
  if (effectiveWidth >= NET_WIDTH_THREE_COL) {
    return { mode: pref.mode, showListInline: true, listAsDrawer: false, showSideInline: wantSide, sideAsDrawer: false }
  }
  if (effectiveWidth >= NET_WIDTH_TWO_COL) {
    return { mode: pref.mode, showListInline: true, listAsDrawer: false, showSideInline: false, sideAsDrawer: wantSide }
  }
  return { mode: pref.mode, showListInline: false, listAsDrawer: true, showSideInline: false, sideAsDrawer: wantSide }
}
