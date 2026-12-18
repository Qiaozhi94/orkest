/**
 * BUG-20261025003 —— 竖栏项（九项固定区 + 插件区入口）的常态 / 悬停 / 当前项 / 置灰配色，照基线 `VS-05`
 * （`ui-reference/orkest-baseline/assets/app.css` 的 `.main-rail > button` dsh 覆盖段）：
 * 常态次级文字色；悬停实色悬停底 + 主文字色；当前项（`aria-current="page"`）侧栏选中底色 + 链接色、标签字重 500；
 * 置灰项说明色、悬停不变。颜色经 `@qiaozhi/orkest-contracts/ui-tokens` 统一消费，样式表由 `Rail` 渲染一次。
 * @module @qiaozhi/orkest-core-ui/client/rail-style
 */
import { UI_TOKENS } from '@qiaozhi/orkest-contracts/ui-tokens'

const ITEM = '[data-orkest-rail] :is([data-rail-item], [data-rail-plugin])'

export const RAIL_TOKENS = {
  idle: UI_TOKENS.secondary,
  hoverBg: UI_TOKENS.hoverSolid,
  hoverLabel: UI_TOKENS.label,
  activeBg: UI_TOKENS.activeBg,
  activeLabel: UI_TOKENS.link,
  off: UI_TOKENS.caption,
} as const

export const RAIL_STYLE_CSS = [
  '[data-orkest-rail] { --dsw-corner-shape: round; }',
  'div:has(> [data-slot="sidebar"] > [data-orkest-rail]) { border-right-color: var(--dsw-alias-border-l2); }',
  '[data-rail-main] .rail-gap { flex: none; height: 1px; margin: 6px 8px; background: var(--dsw-alias-border-l2); }',
  ':is([data-rail-item], [data-settings-face], [data-ntf-bell]) > small { font-size: 11px; line-height: 14px; letter-spacing: -0.01em; color: inherit; }',
  ':is([data-rail-item], [data-settings-face]) > svg { stroke-width: 1.6; }',
  `[data-rail-settings] { position: relative; display: grid; place-items: center; color: ${RAIL_TOKENS.idle}; }`,
  '[data-rail-settings] [data-settings-face] { grid-area: 1 / 1; pointer-events: none; box-sizing: border-box; }',
  // 取消宿主启动器外层的 36px 占位，让真实按钮与设置图文共用整个网格。
  '[data-rail-settings] :has(button[aria-haspopup]) { display: contents; }',
  '[data-rail-settings] button[aria-haspopup] { grid-area: 1 / 1; width: 100%; height: 100%; border-radius: 8px; }',
  '[data-rail-settings] button > * { display: none; }',
  `[data-rail-settings]:hover { color: ${RAIL_TOKENS.hoverLabel}; }`,
  `[data-rail-item][aria-current="page"]::before { content: ''; position: absolute; left: -6px; height: 21px; width: 3px; top: calc(50% - 10px); border-radius: 0 3px 3px 0; background: ${RAIL_TOKENS.activeLabel}; }`,
  `${ITEM} { color: ${RAIL_TOKENS.idle}; background: transparent; cursor: pointer; transition: background-color 0.12s, color 0.12s; }`,
  `${ITEM}:hover:not([aria-current="page"]):not([data-rail-off]) { background: ${RAIL_TOKENS.hoverBg}; color: ${RAIL_TOKENS.hoverLabel}; }`,
  `${ITEM}[aria-current="page"] { background: ${RAIL_TOKENS.activeBg}; color: ${RAIL_TOKENS.activeLabel}; }`,
  `${ITEM}[aria-current="page"] > small { font-weight: 500; }`,
  `${ITEM}[data-rail-off] { color: ${RAIL_TOKENS.off}; cursor: not-allowed; }`,
  `@media (prefers-reduced-motion: reduce) { ${ITEM} { transition: none; } }`,
].join('\n')
