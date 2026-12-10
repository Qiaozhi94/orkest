/**
 * BUG-20261109003 / BUG-20261110003 —— 基线稿分栏工作面（`.split-surface`：运行时面、项目面）共用的左栏规则：
 * `ui-reference/orkest-baseline/assets/app.css` 的 `.sp-list` / `.sp-head` / `.sp-item`（5097–5206），按基线页面上实际生效的值搬。
 * 两个工作面各自挂在自己的根选择器下（不外溢），只差的部分（「＋」能不能点、行首是状态点还是项目符号）由各自的样式表补。
 * 只用 dsh 语义 token：基线 `--border`（.06）取 `border-l1`、`--faint` 取 `label-tertiary`、`--accent` 取 `state-business-primary`、
 * `--accent-soft` 取 `specific-bubble`、`--panel-2` 取 `specific-sidebar-fill`（同 `tokens.css` 的映射）。
 * @module @qiaozhi/orkest-core-ui/client/views/split-surface-style
 */
import { T } from './styles.ts'

export const SPLIT = {
  border: T.border,
  faint: T.tertiary,
  accent: 'var(--dsw-alias-state-business-primary)',
  accentSoft: 'var(--dsw-specific-bubble)',
  panel2: 'var(--dsw-specific-sidebar-fill)',
  panel3: `var(--dsw-alias-interactive-bg-hover-solid, ${T.hover})`,
} as const

/** 左栏（.sp-list / .sp-head / .sp-item）。`S` 是工作面根选择器。 */
export function splitListRules(S: string): readonly string[] {
  const { border: BORDER, faint: FAINT, accent: ACCENT, accentSoft: ACCENT_SOFT, panel2: PANEL_2 } = SPLIT
  return [
    `${S} .sp-list { display: flex; flex-direction: column; min-height: 0; border-right: 1px solid ${BORDER}; background: ${PANEL_2}; }`,
    `${S} .sp-list > * { flex: 0 0 auto; }`,
    `${S} .sp-list > .sp-scroll { flex: 1 1 auto; min-height: 0; overflow: auto; padding-bottom: 20px; }`,
    `${S} .sp-head { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 8px; padding: 14px 12px 10px; }`,
    `${S} .sp-head > p { margin: 0; min-width: 0; font-size: 13px; font-weight: 650; }`,
    `${S} .sp-head small { margin-left: 6px; color: ${FAINT}; font-size: 11px; font-weight: 400; }`,
    `${S} .sp-head > button { display: grid; place-items: center; width: 24px; height: 24px; padding: 0; border: 1px solid ${BORDER}; border-radius: 6px; background: transparent; color: ${T.caption}; font: inherit; }`,
    `${S} .sp-item { display: grid; grid-template-columns: 8px minmax(0, 1fr); align-items: center; gap: 9px; width: 100%; padding: 8px 12px; border: 0; border-left: 2px solid transparent; background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer; }`,
    `${S} .sp-item:hover { background: var(--dsw-alias-interactive-bg-hover-solid, ${T.hover}); }`,
    `${S} .sp-item.active { border-left-color: ${ACCENT}; background: ${ACCENT_SOFT}; }`,
    `${S} .sp-item strong { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; font-weight: 600; }`,
    `${S} .sp-item small { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; margin-top: 2px; color: ${FAINT}; font-size: 11px; }`,
  ]
}
