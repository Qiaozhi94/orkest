/**
 * BUG-20261025003 —— 竖栏项（九项固定区 + 插件区入口）的常态 / 悬停 / 当前项 / 置灰配色，照基线 `VS-05`
 * （`ui-reference/orkest-baseline/assets/app.css` 的 `.main-rail > button` dsh 覆盖段）：
 * 常态次级文字色；悬停实色悬停底 + 主文字色；当前项（`aria-current="page"`）侧栏选中底色 + 链接色、标签字重 500；
 * 置灰项说明色、悬停不变。颜色只在这里定（内联样式写不了 `:hover`，也会压过样式表），样式表由 `Rail` 渲染一次。
 * @module @qiaozhi/orkest-core-ui/client/rail-style
 */

const ITEM = '[data-orkest-rail] :is([data-rail-item], [data-rail-plugin])'

export const RAIL_TOKENS = {
  idle: 'var(--dsw-alias-label-secondary)',
  hoverBg: 'var(--dsw-alias-interactive-bg-hover-solid)',
  hoverLabel: 'var(--dsw-alias-label-primary)',
  activeBg: 'var(--dsw-specific-sidebar-nav-item-active-accent)',
  activeLabel: 'var(--dsw-alias-link)',
  off: 'var(--dsw-alias-label-caption)',
} as const

export const RAIL_STYLE_CSS = [
  `${ITEM} { color: ${RAIL_TOKENS.idle}; background: transparent; cursor: pointer; transition: background-color 0.12s, color 0.12s; }`,
  `${ITEM}:hover:not([aria-current="page"]):not([data-rail-off]) { background: ${RAIL_TOKENS.hoverBg}; color: ${RAIL_TOKENS.hoverLabel}; }`,
  `${ITEM}[aria-current="page"] { background: ${RAIL_TOKENS.activeBg}; color: ${RAIL_TOKENS.activeLabel}; }`,
  `${ITEM}[aria-current="page"] > small { font-weight: 500; }`,
  `${ITEM}[data-rail-off] { color: ${RAIL_TOKENS.off}; cursor: not-allowed; }`,
  `@media (prefers-reduced-motion: reduce) { ${ITEM} { transition: none; } }`,
].join('\n')
