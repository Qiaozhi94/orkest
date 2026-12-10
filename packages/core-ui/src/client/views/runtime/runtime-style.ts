/**
 * BUG-20261109003 —— 运行时面照基线稿的样式表：取自 `ui-reference/orkest-baseline/assets/app.css` 的 `.sp-*`（5097–5206：左栏）、
 * `.rt-*`（8674–8714：机器头、胶囊 tab、正文、表格、卡片、信息行、标签）与 `.dd-quota`（8612），按基线页面上**实际生效**的结果搬
 * （基线里 `.rt-card p` 等更早的规则会压过后写的同名规则：卡片内段落 11.5px / 行高 1.7、tab 行下外边距 16px，照搬生效值）。
 * 只用 dsh 语义 token：基线的 `--border`（.06，官方没有同值 alias）取 `border-l1`、`--faint` 取 `label-tertiary`、`--accent` 取
 * `state-business-primary`、`--accent-soft` 取 `specific-bubble`、`--panel-2` 取 `specific-sidebar-fill`（同 `tokens.css` 的映射）。
 * 规则都挂在 `[data-runtime-surface]` 下，不外溢到别的工作面。样式表由 `RuntimeSurface` 渲染一次。左栏 `.sp-*` 与项目面共用（BUG-20261110003）。
 * @module @qiaozhi/orkest-core-ui/client/views/runtime/runtime-style
 */
import { SPLIT, splitListRules } from '../split-surface-style.ts'
import { T } from '../styles.ts'

const S = '[data-runtime-surface]'
const BORDER = SPLIT.border
const FAINT = SPLIT.faint

const rules: readonly string[] = [
  // 整面：左栏 268px + 主栏；只有主栏的正文区滚动（基线 .split-surface / .rt-surface .sp-main）。
  `${S} { position: relative; display: grid; grid-template-columns: 268px minmax(0, 1fr); width: 100%; height: 100%; min-height: 0; overflow: hidden; color: ${T.label}; }`,
  // 左栏（.sp-list / .sp-head / .sp-item）：与项目面共用（split-surface-style.ts）；运行时面的「＋」是置灰占位（多机后续版本开放）。
  ...splitListRules(S),
  `${S} .sp-head > button { cursor: not-allowed; }`,
  `${S} .signal { width: 7px; height: 7px; margin-top: 4px; border-radius: 50%; background: ${T.success}; }`,
  // 主栏：机器头 → tab → 正文（.sp-main / .rt-head / .rt-machine-head）。
  `${S} .sp-main { display: flex; flex-direction: column; min-width: 0; min-height: 0; }`,
  `${S} .rt-head { flex: none; padding: 14px 18px 8px; }`,
  `${S} .rt-head h1 { margin: 0; color: ${T.label}; font-size: 16px; font-weight: 700; }`,
  `${S} .rt-meta { margin: 4px 0 0; color: ${FAINT}; font-size: 12px; }`,
  `${S} .rt-counts { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 18px; margin: 8px 0 0; color: ${T.secondary}; font-size: 12px; }`,
  `${S} .rt-pause { padding: 1px 10px; border: 1px solid ${BORDER}; border-radius: 8px; background: transparent; color: ${T.caption}; font: inherit; font-size: 12px; cursor: not-allowed; }`,
  `${S} .rt-tabs { flex: none; display: flex; flex-wrap: wrap; gap: 6px; margin: 0 0 16px; padding: 0 18px 10px; border-bottom: 1px solid ${BORDER}; }`,
  `${S} .rt-tabs button { display: inline-flex; align-items: center; gap: 6px; padding: 5px 12px; border: 1px solid ${T.border2}; border-radius: 999px; background: transparent; color: ${T.secondary}; font: inherit; font-size: 13px; cursor: pointer; }`,
  `${S} .rt-tabs button.active { border-color: transparent; background: var(--dsw-specific-sidebar-nav-item-active-accent); color: ${T.link}; }`,
  `${S} .rt-dot { flex: none; width: 7px; height: 7px; border-radius: 50%; background: ${T.success}; }`,
  `${S} .rt-dot.disabled { background: ${T.caption}; }`,
  `${S} .rt-dot.offline, ${S} .rt-dot.unknown, ${S} .rt-dot.unavailable { background: ${T.warn}; }`,
  `${S} .rt-dot.failed { background: ${T.error}; }`,
  `${S} .rt-body { flex: 1 1 auto; min-height: 0; padding: 12px 18px 24px; overflow-y: auto; }`,
  // 正文：节标题、表格、卡片、信息行、说明、标签。
  `${S} .rt-h { display: flex; align-items: baseline; margin: 14px 0 6px; font-size: 13px; font-weight: 700; }`,
  `${S} .rt-h small { margin-left: 8px; color: ${FAINT}; font-size: 11px; font-weight: 400; }`,
  `${S} .rt-h > .rt-h-act { margin-left: auto; display: inline-flex; align-items: center; gap: 8px; font-size: 12px; font-weight: 400; }`,
  `${S} .rt-table { width: 100%; border-collapse: collapse; font-size: 13px; }`,
  `${S} .rt-table th, ${S} .rt-table td { padding: 7px 8px; border-bottom: 1px solid ${BORDER}; text-align: left; vertical-align: top; }`,
  `${S} .rt-table th { color: ${FAINT}; font-size: 12px; font-weight: 500; white-space: nowrap; }`,
  // F048 FR-001：适配器名、状态首行、版本、组合数、档次文字、模型 / 深度单行；原因行与状态未知文字单行省略（悬停看全文）；额度只在段之间换行
  `${S} [data-runtime-table="adapters"] td:not(:nth-child(4)) { white-space: nowrap; }`,
  `${S} .rt-status { display: inline-flex; align-items: center; max-width: 28em; white-space: nowrap; }`,
  `${S} .rt-status-text { overflow: hidden; text-overflow: ellipsis; }`,
  `${S} .rt-reason { display: block; max-width: 28em; overflow: hidden; color: ${FAINT}; font-size: 11px; text-overflow: ellipsis; white-space: nowrap; }`,
  `${S} .dd-quota .q-seg, ${S} [data-combo-tier], ${S} [data-combo-group-tier], ${S} .rt-tier { white-space: nowrap; }`,
  `${S} .rt-table[data-runtime-table^="combos-"]:not([data-runtime-table="combos-all"]) td:nth-child(2), ${S} .rt-table[data-runtime-table^="combos-"]:not([data-runtime-table="combos-all"]) td:nth-child(3) { white-space: nowrap; }`,
  // F048 FR-003 / UX-001：模型行与展开后的深度行
  `${S} .rt-table tr.rt-group { cursor: pointer; }`,
  `${S} .rt-group-toggle { display: inline-flex; align-items: center; gap: 4px; padding: 0; border: 0; background: transparent; color: inherit; font: inherit; white-space: nowrap; cursor: pointer; }`,
  `${S} .rt-group-toggle > i { color: ${FAINT}; font-size: 11px; font-style: normal; }`,
  `${S} .rt-efforts { display: inline-flex; flex-wrap: wrap; gap: 4px; margin-left: 4px; }`,
  `${S} .rt-efforts .rt-combo-tag { margin-left: 0; }`,
  `${S} .rt-table tr.rt-sub > td:first-child { padding-left: 28px; }`,
  `${S} .rt-table td .rt-dot { display: inline-block; margin-right: 6px; }`,
  `${S} .rt-table tr[data-clickable] { cursor: pointer; }`,
  `${S} .rt-table td > .rt-why { display: block; margin-top: 2px; }`,
  `${S} .rt-table.caps td:nth-child(2) { width: 56px; text-align: center; }`,
  `${S} .cap-ok { color: ${T.success}; }`,
  `${S} .cap-no { color: ${T.error}; }`,
  `${S} .cap-unknown { color: ${T.warnLabel}; }`,
  `${S} .rt-card { display: grid; gap: 6px; padding: 14px 16px; border: 1px solid ${BORDER}; border-radius: 12px; background: ${T.layer1}; }`,
  `${S} .rt-card p { margin: 2px 0 0; color: ${T.secondary}; font-size: 11.5px; line-height: 1.7; }`,
  `${S} .rt-line { display: flex; flex-wrap: wrap; align-items: baseline; gap: 6px 12px; }`,
  `${S} .rt-line > small:first-child { min-width: 72px; color: ${FAINT}; font-size: 12px; }`,
  `${S} .rt-line > span { display: inline-flex; flex-wrap: wrap; align-items: baseline; gap: 0 6px; }`,
  `${S} .rt-line button, ${S} .rt-h-act button { padding: 3px 10px; border: 1px solid ${T.border2}; border-radius: 8px; background: transparent; color: ${T.label}; font: inherit; font-size: 12px; cursor: pointer; }`,
  `${S} .rt-line button:disabled, ${S} .rt-h-act button:disabled { color: ${T.caption}; cursor: default; }`,
  `${S} .rt-card-head { align-items: center; }`,
  `${S} .rt-card-head > strong { color: ${T.label}; font-size: 15px; font-weight: 600; }`,
  `${S} .rt-card-head > .rt-card-act { margin-left: auto; display: inline-flex; align-items: center; gap: 8px; }`,
  `${S} .rt-why { flex: 1 1 100%; color: ${FAINT}; font-size: 11px; }`,
  `${S} .rt-note { margin: 2px 0 0; color: ${FAINT}; font-size: 12px; line-height: 1.6; }`,
  `${S} .rt-note.warn, ${S} .rt-card p.rt-note.warn { color: ${T.warnLabel}; }`,
  `${S} .rt-unknown { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; margin: 8px 0 0; padding: 8px 10px; border-radius: 8px; background: ${T.warnBg}; color: ${T.warnLabel}; font-size: 12px; }`,
  `${S} .rt-card p.rt-unknown { color: ${T.warnLabel}; font-size: 12px; }`,
  `${S} .rt-unknown button { padding: 3px 10px; border: 1px solid ${T.border2}; border-radius: 8px; background: ${T.layer1}; color: ${T.label}; font: inherit; font-size: 12px; cursor: pointer; }`,
  `${S} .rt-combo-tag { display: inline-block; margin-left: 8px; padding: 0 7px; border: 1px solid ${T.border2}; border-radius: 999px; color: ${T.secondary}; font-size: 11px; line-height: 16px; }`,
  `${S} .rt-combo-tag.off { border-color: transparent; background: ${T.warnBg}; color: ${T.warnLabel}; }`,
  `${S} .rt-tier { display: inline-flex; align-items: center; gap: 4px; padding: 0; border: 0; background: transparent; color: inherit; font: inherit; cursor: pointer; }`,
  `${S} .rt-tier > i { color: ${FAINT}; font-size: 11px; font-style: normal; }`,
  `${S} .rt-tier:hover > i { color: ${T.label}; }`,
  `${S} .rt-tier-error { margin-left: 8px; color: ${T.error}; font-size: 12px; }`,
  `${S} .dd-quota { display: inline-flex; flex-wrap: wrap; align-items: baseline; gap: 6px; color: ${T.secondary}; font-size: 12px; font-variant-numeric: tabular-nums; }`,
  `${S} .dd-quota .q-seg.full { color: ${T.error}; font-weight: 600; }`,
  `${S} .dd-quota.offline { color: ${T.warnLabel}; }`,
  `${S} .dd-quota[title] { cursor: help; }`,
  // F014 派生区（VS-57 成员进程、VS-58 工具表）。
  `${S} .rt-processes [data-member-memory] { white-space: nowrap; font-variant-numeric: tabular-nums; }`,
  `${S} .rt-tool-table td { width: 50%; }`,
  `${S} .rt-tools { display: flex; flex-wrap: wrap; gap: 4px 6px; }`,
  `${S} .rt-tools code { padding: 0 6px; border: 1px solid ${BORDER}; border-radius: 6px; font-size: 12px; line-height: 18px; }`,
  `${S} .rt-link { color: ${T.link}; }`,
  `${S} .rt-state { margin: 12px 18px; color: ${FAINT}; font-size: 12px; }`,
  `${S} .rt-state.error { color: ${T.error}; }`,
  `${S} .rt-inventory { display: grid; gap: 12px; }`,
  `${S} .rt-provider { padding: 14px 16px; border: 1px solid ${T.border2}; border-radius: 12px; background: ${T.layer1}; min-width: 0; }`,
  `${S} .rt-provider-head { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 14px; }`,
  `${S} .rt-provider-head > div { display: inline-flex; align-items: baseline; gap: 8px; }`,
  `${S} .rt-provider-head h3 { margin: 0; font-size: 14px; font-weight: 650; }`,
  `${S} .rt-provider-head small, ${S} .rt-muted { color: ${T.secondary}; }`,
  `${S} .rt-action { margin-left: auto; padding: 4px 10px; color: ${T.link}; background: transparent; border: 1px solid ${T.border2}; border-radius: 8px; font: inherit; cursor: pointer; }`,
  `${S} .rt-action:hover, ${S} .rt-detail > summary:hover { background: ${T.layer1}; }`,
  `${S} .rt-account-overview { display: grid; grid-template-columns: minmax(100px, 1.15fr) minmax(105px, 1fr) minmax(105px, 1fr) minmax(135px, 1.4fr); align-items: start; gap: 8px 16px; padding: 12px 0; border-top: 1px solid ${BORDER}; font-size: 13px; overflow-wrap: anywhere; }`,
  `${S} .rt-provider .rt-account-overview { margin-top: 8px; }`,
  `${S} .rt-account-overview strong { font-weight: 600; }`,
  `${S} .rt-account-reason { display: block; color: ${T.secondary}; }`,
  `${S} .rt-quota-windows { display: grid; gap: 4px; margin: 0; padding: 0; list-style: none; font-variant-numeric: tabular-nums; }`,
  `${S} .rt-quota-windows li { display: flex; flex-wrap: wrap; gap: 0 8px; }`,
  `${S} .rt-quota-windows [data-quota-window="full"] > span { color: ${T.error}; font-weight: 600; }`,
  `${S} .rt-quota-windows small { color: ${T.secondary}; }`,
  `${S} .rt-detail { margin: 4px 0; min-width: 0; }`,
  `${S} .rt-detail > summary { width: fit-content; padding: 5px 8px; border-radius: 6px; color: ${T.link}; cursor: pointer; font-size: 13px; }`,
  `${S} .rt-agy-account { margin-bottom: 10px; }`,
  `${S} .rt-agy-account code { overflow-wrap: anywhere; }`,
  `${S} .rt-agy-accounts input { min-width: 0; max-width: 100%; border: 1px solid ${T.border2}; border-radius: 6px; padding: 4px 8px; background: transparent; color: inherit; font: inherit; }`,
  `${S} .rt-screen-reader { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }`,
  `@media (max-width: 1150px) { ${S} .rt-account-overview { grid-template-columns: repeat(2, minmax(0, 1fr)); } }`,
  `@media (max-width: 760px) { ${S} { grid-template-columns: minmax(0, 1fr); grid-template-rows: auto minmax(0, 1fr); } ${S} .sp-list { max-height: 120px; } }`,
  // F046：登录态行的「在终端登录」确认层与降级区（基线 VS-28 `.rt-login-confirm`）
  `${S} .rt-login-confirm { display: grid; gap: 6px; margin: 4px 0 8px; padding: 10px 12px; border: 1px solid ${BORDER}; border-radius: 8px; }`,
  `${S} .rt-login-confirm p { margin: 0; }`,
  `${S} .rt-login-acts { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; justify-content: flex-end; }`,
  `${S} .rt-login-degraded { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }`,
  // F046 改版：登录弹窗（盖住运行时面，不出现终端）
  // 只盖运行时面（竖栏仍可点：切走即取消登录，AC-010）
  `${S} .rt-login-backdrop { position: absolute; inset: 0; z-index: 50; display: grid; place-items: center; background: var(--dsw-alias-overlay-backdrop, rgba(0, 0, 0, 0.35)); }`,
  `${S} .rt-login-dialog { display: grid; gap: 10px; width: min(480px, calc(100vw - 32px)); padding: 18px 20px; border: 1px solid ${BORDER}; border-radius: 12px; background: var(--dsw-alias-surface-primary, Canvas); color: ${T.label}; }`,
  `${S} .rt-login-dialog p { margin: 0; }`,
  `${S} .rt-login-code { font-family: var(--dsw-alias-font-mono, monospace); font-size: 22px; letter-spacing: 2px; }`,
  `${S} .rt-login-codeform { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }`,
  `${S} .rt-login-codeform input { flex: 1 1 220px; padding: 4px 8px; border: 1px solid ${BORDER}; border-radius: 6px; background: transparent; color: inherit; font: inherit; }`,
]

export const RUNTIME_CSS = rules.join('\n')
