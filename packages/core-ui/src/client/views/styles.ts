/**
 * 工作面共享样式：从 `@qiaozhi/orkest-contracts/ui-tokens` 消费统一 `--dsw-*` 语义 token、圆角与禁用透明度，不写色值。
 * @module @qiaozhi/orkest-core-ui/client/views/styles
 */
import type { CSSProperties } from 'react'

import {
  UI_DISABLED_OPACITY,
  UI_EMPTY_STATE_LIFT_PX,
  UI_RADIUS,
  UI_FONT_TEXT,
  UI_TOKENS,
} from '@qiaozhi/orkest-contracts/ui-tokens'

export const T = UI_TOKENS
// v2.0 interaction.css 选中底色和标签文字。覆盖仅限 Orkest，宿主其余界面保留原有主题。
export const activeTabColor = `color-mix(in srgb, ${T.link} 72%, ${T.label})`
// orkest:allow-color-literal: v2.0/src/web/index.html 引用的 tokens.css 中 deepseek-400 原值。宿主 0.2.2 已提亮同名 token。
export const designDarkLink = 'rgb(103, 158, 254)'
export const activeRowDark = `color-mix(in srgb, ${T.link} 22%, ${T.bg})`
export const workbenchTheme = `
[data-orkest-workbench] { --dsw-corner-shape: round; --ork-row-active: ${T.activeBg}; }
[data-orkest-workbench] {
  --ork-rule: color-mix(in srgb, ${T.label} 9%, transparent);
  & [data-detail-body] { container-type: inline-size; padding: 20px clamp(12px, 3vw, 28px) 36px; }
  & [data-detail-grid] {
    display: grid; grid-template-columns: minmax(0, 1.85fr) minmax(308px, 1fr);
    align-items: start; gap: clamp(28px, 3.3vw, 64px); font-size: 14px; line-height: 1.55;
    overflow-wrap: anywhere;
    & > div, & > aside { display: grid; grid-template-columns: minmax(0, 1fr); gap: 23px; min-width: 0; }
    & section { min-width: 0; }
    & h3 { margin: 0 0 10px; font-size: 15px; font-weight: 600; line-height: 26px; }
    & [data-detail-brief] {
      padding: 16px 19px; border: 1px solid var(--ork-rule); border-radius: 10px; background: ${T.sidebarFill};
      & h2 { margin: 8px 0 5px; font-size: 19px; line-height: 1.5; font-weight: 600; letter-spacing: -.02em; text-wrap: pretty; }
      & [data-overview-goal] { margin: 0; line-height: 1.65; color: ${T.secondary}; }
    }
    & [data-overview-next] { display: flex; gap: 13px; flex-wrap: wrap; margin-top: 11px; line-height: 1.7; }
    & [data-detail-row] { border-top: 1px solid var(--ork-rule); padding: 10px 0; }
  }
  @container (max-width: 870px) {
    & [data-detail-grid] { grid-template-columns: minmax(0, 1fr); gap: 20px; }
  }
  @container (width < 680px) {
    & [data-detail-grid] > :is(div, aside) { gap: 18px; }
    & [data-detail-grid] [data-detail-brief] { padding: 13px; }
  }
  & .orkest-output-row-btn:not(:disabled):hover,
  & .orkest-output-expand:hover { background: ${T.hover} !important; }
  & .orkest-output-card-header:hover { background: ${T.hoverSolid} !important; }
  & :is(.orkest-output-row-btn, .orkest-output-card-header, .orkest-output-expand):focus-visible {
    outline: 2px solid ${T.link}; outline-offset: -2px;
  }
}
body[data-ds-dark-theme] [data-orkest-workbench] { --dsw-alias-link: ${designDarkLink}; --ork-row-active: ${activeRowDark}; }
`
export const workbenchText: CSSProperties = { fontFamily: UI_FONT_TEXT, fontVariantNumeric: 'tabular-nums', fontSize: 14, lineHeight: '22px' }

export const column: CSSProperties = { boxSizing: 'border-box', minHeight: 0, overflow: 'auto' }

export const muted: CSSProperties = { color: T.tertiary, fontSize: 12 }

export const card: CSSProperties = {
  border: `1px solid ${T.border}`,
  borderRadius: UI_RADIUS.md,
  padding: '8px 12px',
  background: T.layer1,
}

/** 置灰控件：保留可见（置灰一律不隐藏，PRD §3.3），只降对比度并禁止点击（对齐 dsh opacity: 0.4）。 */
export const greyed: CSSProperties = { opacity: UI_DISABLED_OPACITY, cursor: 'not-allowed' }

/**
 * 整栏 / 整区空态的居中位置（BUG-20261031001 / 002）：都按所在栏的**整列高度**居中、再统一上提同一距离，
 * 左栏空态与主区空态因此在同一水平线上（用像素而非百分比：padding 百分比按宽度算，两栏宽度不同会错开）。
 */
export const EMPTY_STATE_LIFT_PX = UI_EMPTY_STATE_LIFT_PX

export const stateBox: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'flex-start',
  gap: 8,
  padding: 16,
  color: T.secondary,
}

/** v2.0 工作面共用页头和标签栏。 */
export const paperHead: CSSProperties = {
  flex: 'none', padding: '18px clamp(12px, 3vw, 28px) 0', borderBottom: `1px solid ${T.border2}`,
}
export const paperTabs: CSSProperties = {
  display: 'flex', gap: 24, alignItems: 'stretch', overflowX: 'auto', scrollbarWidth: 'none', marginTop: 12,
}
export function paperTab(active: boolean): CSSProperties {
  return {
    height: 38, padding: 0, border: 'none', background: 'transparent', whiteSpace: 'nowrap',
    color: active ? activeTabColor : T.secondary, font: 'inherit', fontSize: 13, fontWeight: active ? 600 : 400,
    cursor: 'pointer', borderBottom: `2px solid ${active ? activeTabColor : 'transparent'}`,
  }
}

/** 新建、任务续聊与独立会话续聊共用的消息输入框外沿。 */
export const composerFrameCss = `
:is([data-orkest-workbench] [data-composer-card=""], [data-new-entry-stack] [data-new-entry-card]) {
  --dsw-elevation-stroke-color: ${T.border2};
  border: 0;
  border-radius: var(--dsw-radius-panel);
  background: var(--dsw-specific-input-major);
  box-shadow: var(--dsw-elevation-soft);
}
:is([data-orkest-workbench] [data-composer-card=""], [data-new-entry-stack] [data-new-entry-card]):has(> :is([data-orkest-composer-input], [data-new-entry-goal]):focus) {
  outline: 1px solid ${T.link};
}
:is([data-composer-card=""], [data-new-entry-card]) > :is([data-orkest-composer-input], [data-new-entry-goal]):focus { outline: none; }
:is([data-orkest-composer-input], [data-new-entry-goal])::placeholder { color: ${T.secondary}; opacity: 1; }
`
