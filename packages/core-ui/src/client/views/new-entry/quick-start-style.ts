/** 起手行容器：`<div data-quick-starts>`。 */
export const QUICK_STARTS_ATTR = 'data-quick-starts'
/** 单个起手按钮：`<button data-quick-start={id}>`（e2e 与基线断言沿用这个锚点）。 */
export const QUICK_START_ATTR = 'data-quick-start'
/** 第 i 个按钮的进场延迟（CSS 变量）。 */
export const QUICK_START_DELAY_VAR = '--orkest-quick-start-delay'
/** 相邻两个按钮的进场间隔（ms，照 zcode）。 */
export const QUICK_START_STAGGER_MS = 65

export const quickStartDelayOf = (index: number): string => `${String(index * QUICK_START_STAGGER_MS)}ms`

// 布局、描边和图标直接来自 v2.0 的 entry.css，沿用原有进场动画。
export const QUICK_START_CSS = [
  '[data-new-entry-stack] .entry-starts { margin-top: 0; min-width: 0; }',
  '[data-new-entry-stack] .entry-starts::-webkit-scrollbar { display: none; }',
  '@keyframes orkest-quick-start-in { from { opacity: 0; clip-path: inset(0 0 100%); transform: translateY(-12px); } to { opacity: 1; clip-path: inset(0); transform: translateY(0); } }',
  `[${QUICK_START_ATTR}] { animation: orkest-quick-start-in 0.26s cubic-bezier(0.22, 1, 0.36, 1) var(${QUICK_START_DELAY_VAR}, 0s) backwards; transition: background-color 0.12s; }`,
  `@media (prefers-reduced-motion: reduce) { [${QUICK_START_ATTR}] { animation: none; } }`,
].join('\n')
