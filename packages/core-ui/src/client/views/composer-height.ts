/**
 * 输入框高度随内容自动长高（2026-10-12 用户选定，照 dsh 原生输入框 ui-conversation InputBar：编辑区随内容长高、超过 14 行出滚动条）。
 * 取代 BUG-20261012004 的「顶边分隔线拖动调高度」：空着时只占约 2 行，写长指令时跟着长，发出后缩回。
 * 纯函数，node 单测覆盖；视图只负责量内容高度。
 * @module @qiaozhi/orkest-core-ui/client/views/composer-height
 */

/** 空着时的高度（行）。 */
export const MIN_LINES = 2
/** 长到这么多行就不再长，框内滚动（与 dsh 原生一致）。 */
export const MAX_LINES = 14

/**
 * 由内容高度算输入框高度：夹在 [MIN_LINES, MAX_LINES] 行之间；超过上限时框内滚动。
 * @param contentHeight - 内容实际需要的高度（textarea 先设为 auto 后的 scrollHeight，含上下内边距）。
 * @param lineHeight - 一行的高度（px）。
 * @param paddingY - 上下内边距之和（px）。
 */
export function autoHeightOf(contentHeight: number, lineHeight: number, paddingY: number): { readonly height: number; readonly scroll: boolean } {
  const min = Math.round(lineHeight * MIN_LINES + paddingY)
  const max = Math.round(lineHeight * MAX_LINES + paddingY)
  const need = Math.ceil(contentHeight)
  return { height: Math.min(Math.max(need, min), max), scroll: need > max }
}
