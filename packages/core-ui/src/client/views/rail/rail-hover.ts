/**
 * F038（FR-005；CODE-022）—— 左栏行的悬停动作：行内的恢复按钮平时不占视觉（opacity 0），悬停整行或键盘聚焦到行内时出现。
 * 按钮始终在 DOM 里、可聚焦可点击（不是 display:none），所以键盘与自动化不受影响。样式表由 `RailPane` 渲染一次。
 * @module @qiaozhi/orkest-core-ui/client/views/rail/rail-hover
 */

/** 行容器上的标记：`<div data-rail-row>`。 */
export const RAIL_ROW_ATTR = 'data-rail-row'
/** 悬停才出现的按钮上的标记：`<Button data-rail-hover>`。 */
export const RAIL_HOVER_ATTR = 'data-rail-hover'

export const RAIL_HOVER_CSS = [
  `[${RAIL_ROW_ATTR}] [${RAIL_HOVER_ATTR}] { opacity: 0; transition: opacity 0.12s; }`,
  `[${RAIL_ROW_ATTR}]:hover [${RAIL_HOVER_ATTR}], [${RAIL_ROW_ATTR}]:focus-within [${RAIL_HOVER_ATTR}] { opacity: 1; }`,
].join('\n')
