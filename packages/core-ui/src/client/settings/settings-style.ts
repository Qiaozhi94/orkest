/** v2.0 utilities.css 的设置布局。只影响挂载了 Orkest 设置动作的宿主窗口。 */
import { UI_FONT_TEXT } from '@qiaozhi/orkest-contracts/ui-tokens'
import { activeRowDark, designDarkLink, T } from '../views/styles.ts'

// orkest:allow-color-literal: v2.0 runtime/assets/dsh-primitives.css 的 --dsw-shadow-lv3，宿主同名变量的层数和半径均已变化。
const dialogShadow = '0 8px 24px rgba(0, 0, 0, 0.16), 0 2px 6px rgba(0, 0, 0, 0.08)'

export const frameStyle = `
/* v2.0 workbench.css 的 dialog::backdrop，仅绑定此设置层。 */
[role="presentation"]:has(> [data-shortcut-modal="settings"] [data-settings-frame]) > [aria-hidden="true"] {
  backdrop-filter: blur(2px);
}
[role="dialog"][aria-modal="true"][data-shortcut-modal="settings"]:has([data-settings-frame]) {
  --dsw-corner-shape: round;
  body[data-ds-dark-theme] & { --dsw-alias-link: ${designDarkLink}; }
  box-shadow: ${dialogShadow};
  --pad: 28px;
  --header-pad: var(--pad);
  /* 与原稿置于顶层的 dialog 一样，分类图标在弹窗自己的合成层绘制。 */
  will-change: opacity;
  width: min(1024px, calc(100vw - 56px)); max-width: 100vw;
  height: min(80dvh, 880px); box-sizing: border-box;
  grid-template-columns: 200px minmax(0, 1fr);
  grid-template-rows: 65px minmax(0, 1fr);
  grid-template-areas: 'title header' 'nav options';
  background: ${T.bg}; color: ${T.label}; font-size: 14px; line-height: 22px;
  border: 1px solid ${T.border2}; border-radius: 16px;
  font-family: ${UI_FONT_TEXT}; font-variant-numeric: tabular-nums;
  & > [id] { grid-area: title; }
  & > nav { grid-area: nav; }
  & > nav + div { grid-area: header; }
  & > nav + div + div { grid-area: options; }
  & > [id], & > nav {
    background: ${T.sidebarFill}; border-right: 1px solid ${T.border2};
  }
  & > [id] { padding: 20px 24px 0; font-size: 17px; line-height: 22px; font-weight: 600; }
  & > nav { margin-top: -3px; padding: 0 12px 20px; min-height: 0; }
  & > nav > div {
    display: flex; flex-direction: column; reading-flow: flex-visual;
    padding: 0; overflow: hidden auto; gap: 2px; height: 100%;
  }
  & > nav button { order: 4; }
  & > nav button:disabled { opacity: 1; cursor: not-allowed; }
  & > nav button > span:has([data-pref-label]) { width: auto; flex: none; }
  & > nav button > span:has([data-pref-label]) + span { display: none; }
  & > nav button:has([data-pref-section="general"]) { order: 0; }
  & > nav > div:has([data-pref-section="orkest"])::before {
    content: 'Orkest'; order: 1; flex: none; color: ${T.tertiary};
    padding: 20px 12px 6px; line-height: 18px; font-size: 12px;
  }
  & > nav button:has([data-pref-section="orkest"]) { order: 2; }
  & > nav > div:has([data-pref-section="orkest"])::after {
    content: ''; order: 3; flex: none; border-top: 1px solid ${T.border2}; margin: 12px 8px;
  }
  & > nav button:has([data-pref-section="plugins"]) { order: 4; }
  & > nav button:has([data-pref-section="workbench"]) { order: 5; }
  & > nav button:not(:has([data-pref-section])) { order: 6; }
  & > nav button {
    height: 42px; flex: none; padding: 10px 12px; gap: 12px;
    border-radius: 8px; color: ${T.secondary}; justify-content: flex-start;
  }
  & > nav button[aria-current] { background: ${T.activeBg}; color: ${T.label}; font-weight: 500; }
  body[data-ds-dark-theme] & > nav button[aria-current] { background: ${activeRowDark}; }
  & > nav + div {
    align-items: center; padding: 18px var(--header-pad); height: 65px;
    border-bottom: 1px solid ${T.border2};
  }
  & > nav + div > div { flex: 1; }
  & > nav + div > button { width: 28px; height: 28px; color: ${T.secondary}; }
  /* 仅替换宿主关闭按钮的图形。点击、名称、Tab 顺序和焦点恢复仍由宿主负责。 */
  & [data-settings-close-glyph] { display: none; }
  &:has(> nav + div > button > svg[data-icon^="dsw-icon-close-"]):has([data-settings-frame="detail"]) {
    & > nav + div > button > svg[data-icon^="dsw-icon-close-"] { display: none; }
    & [data-settings-close-glyph] {
      position: absolute; inset-inline-end: var(--header-pad); width: 28px; height: 28px; align-self: center;
      display: flex; align-items: center; justify-content: center; color: ${T.secondary}; pointer-events: none;
    }
  }
  &:has(> nav [data-pref-section="general"]) {
    & > nav button:has([data-pref-section="models"], [data-pref-section="agent-presets"]),
    & [data-document-action] + div:has(> button) { display: none; }
  }
  & [data-settings-advanced] { padding: 12px 18px; }
  & [data-settings-advanced] summary { cursor: pointer; font-weight: 500; }
  & > nav + div + div { padding: 20px var(--pad) 32px; }
  & > nav + div + div:has([data-settings-collab="ready"]):not(:has([data-row-config])) { padding: 0; }
  & [data-settings-frame] { order: -1; min-width: 0; flex: 1; display: flex; align-items: center; gap: 8px; padding-right: 8px; }
  & [data-settings-frame] h2 { margin: 0; font-size: 18px; font-weight: 600; line-height: 24px; flex: 1; }
  & [data-settings-frame] h2:focus { outline: 2px solid ${T.link}; outline-offset: -2px; }
  & [data-settings-back] {
    display: none; width: 28px; height: 28px; padding: 0; align-items: center; justify-content: center;
    border: none; border-radius: 6px; background: none; color: ${T.secondary}; cursor: pointer;
  }
  & [data-settings-back]:hover { color: ${T.label}; background: ${T.hover}; }
  &:has(> nav + div > button:hover) [data-settings-close-glyph] { color: ${T.label}; }
  @media (max-width: 860px) {
    --pad: 18px;
    grid-template-columns: 172px minmax(0, 1fr); width: calc(100vw - 24px); max-width: calc(100vw - 34px);
  }
  @media (max-width: 700px) {
    width: 100vw; max-width: 100vw; height: 100dvh; border: none; border-radius: 0;
    grid-template-rows: 53px minmax(0, 1fr); grid-template-columns: minmax(0, 1fr); grid-template-areas: 'header' 'options';
    & > [id], & > nav { display: none; }
    --header-pad: 12px;
    & > nav + div { height: 53px; padding: var(--header-pad); }
    /* 全屏分级导航的内容独立滚动，单独合成可保持表单圆角与原稿一致。 */
    & > nav + div + div { transform: translateZ(0); }
    & [data-settings-frame] h2 { font-size: 16px; }
    & [data-settings-back] { display: inline-flex; }
    &:has([data-settings-frame="menu"]) {
      grid-template-columns: 1fr auto; grid-template-areas: 'title header' 'nav nav';
      & > [id], & > nav { display: block; border: none; }
      & > nav { overflow-y: auto; margin-top: 0; }
      & > nav button { min-height: 46px; }
      & > nav + div { background: ${T.sidebarFill}; border: none; }
      & > nav + div + div, & [data-settings-frame] { display: none; }
    }
  }
}
`

declare const __ORKEST_PREFERENCES_CSS__: string

// 原稿的局部样式连同断点直接编入包。只补宿主与原稿的通用样式差异、真实保存反馈。
export const collabStyle = `
[data-orkest-preferences] {
  ${__ORKEST_PREFERENCES_CSS__}
  --dsh-hairline-width: 1px; --dsw-radius-sm: 6px;
  color: var(--ink); font-size: 14px; line-height: 22px;
  & h3 { margin: 0 0 10px; font-family: inherit; font-weight: 600; line-height: 22px; }
  & small { display: block; font-size: 12px; line-height: 18px; color: var(--muted); }
  & :is(input, select) { font: inherit; box-sizing: border-box; }
  & .pref-value :disabled { opacity: 0.4; }
  /* 规划入口沿用原稿描边和文字，原生禁用并提供原因。表单只读态仍按原规则置灰。 */
  & .pref-value [data-policy-preview]:disabled { opacity: 1; cursor: not-allowed; }
  & .pref-error { color: color-mix(in srgb, var(--red) 72%, var(--ink)); }
  & .pref-error[role="status"] { color: var(--muted); }
  & .pref-hint { color: color-mix(in srgb, var(--amber) 55%, var(--ink)); }
}
`
