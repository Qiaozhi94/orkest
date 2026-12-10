/**
 * BUG-20261025002 —— 新建页快捷起手照 zcode 起手建议的样式（其前端 `data-v4-draft-suggested-prompts`）：
 * 卡片下方整行居中、单行（放不下横向滚动、不显示滚动条）、间距 16px；描边按钮高 32px、圆角 8px；
 * 图标与文字平时 70% 不透明、悬停或键盘聚焦时 100%；进场逐个从上往下滑入（0.26s，每个间隔 65ms），
 * 系统设了「减少动态效果」时不播。配色与字体随 dsh 主题。样式表由 `NewEntryCard` 渲染一次。
 * @module @qiaozhi/orkest-core-ui/client/views/new-entry/quick-start-style
 */
import { T } from '../styles.ts'

/** 起手行容器：`<div data-quick-starts>`。 */
export const QUICK_STARTS_ATTR = 'data-quick-starts'
/** 单个起手按钮：`<button data-quick-start={id}>`（e2e 与基线断言沿用这个锚点）。 */
export const QUICK_START_ATTR = 'data-quick-start'
/** 第 i 个按钮的进场延迟（CSS 变量）。 */
export const QUICK_START_DELAY_VAR = '--orkest-quick-start-delay'
/** 相邻两个按钮的进场间隔（ms，照 zcode）。 */
export const QUICK_START_STAGGER_MS = 65

export const quickStartDelayOf = (index: number): string => `${String(index * QUICK_START_STAGGER_MS)}ms`

export const QUICK_START_CSS = [
  `[${QUICK_STARTS_ATTR}] { width: 100%; min-width: 0; overflow-x: auto; scrollbar-width: none; }`,
  `[${QUICK_STARTS_ATTR}]::-webkit-scrollbar { display: none; }`,
  '@keyframes orkest-quick-start-in { from { opacity: 0; clip-path: inset(0 0 100%); transform: translateY(-12px); } to { opacity: 1; clip-path: inset(0); transform: translateY(0); } }',
  `[${QUICK_STARTS_ATTR}] > div { display: flex; align-items: center; gap: 16px; width: max-content; margin: 0 auto; }`,
  `[${QUICK_START_ATTR}] { display: inline-flex; align-items: center; gap: 6px; height: 32px; min-width: 0; padding: 0 12px; border: 1px solid ${T.border2}; border-radius: 8px; background: transparent; color: ${T.label}; font: inherit; font-size: 13px; line-height: 18px; white-space: nowrap; cursor: pointer; }`,
  `[${QUICK_START_ATTR}] { animation: orkest-quick-start-in 0.26s cubic-bezier(0.22, 1, 0.36, 1) var(${QUICK_START_DELAY_VAR}, 0s) both; transition: background-color 0.12s; }`,
  `[${QUICK_START_ATTR}] > span { display: inline-flex; align-items: center; opacity: 0.7; transition: opacity 0.12s; }`,
  `[${QUICK_START_ATTR}]:hover { background: ${T.hover}; }`,
  `[${QUICK_START_ATTR}]:hover > span, [${QUICK_START_ATTR}]:focus-visible > span { opacity: 1; }`,
  `@media (prefers-reduced-motion: reduce) { [${QUICK_START_ATTR}] { animation: none; } [${QUICK_START_ATTR}] > span { transition: none; } }`,
].join('\n')
