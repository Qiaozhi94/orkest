/**
 * BUG-20261110003 —— 项目面照基线稿（VS-26）的样式表：取自 `ui-reference/orkest-baseline/assets/app.css` 的 `.sp-*`（左栏，与运行时面共用
 * `split-surface-style.ts`）、`.pane-bar` / `.pane-tabs` / `.pane-task`（4098–4127、4275、5442）、`.project-pane` / `.file-tree` / `.tree-*` / `.tt-icon` /
 * `.tr-search`（4316、5368–5394、5444–5452、5838–5860）、`.fv-*` / `.cl`（5242–5288）、`.sp-form` / `.fm-*`、`.data-list` / `.dl-*`（6003–6011）、
 * `.pill`（221–225）、`.danger-button`，按基线页面上**实际生效**的计算值搬（如「文件访问」卡里段落的 16px、表头与首行之间的两道细线）。
 * 只用 dsh 语义 token（映射同 `tokens.css`：`--panel-3` 取 `interactive-bg-hover-solid`、`--red` 取 `state-error-primary` 等）。
 * 基线没画、spec 要求的（归档视图切换、多根目录切换）沿用同一套类，不另起样式；空态照基线 `.empty-feature`（F042 FR-010 返修）。
 * 规则都挂在 `[data-project-surface]` 下。样式表由 `ProjectSurface` 渲染一次。
 * @module @qiaozhi/orkest-core-ui/client/views/project/project-style
 */
import { SPLIT, splitListRules } from '../split-surface-style.ts'
import { BASE_BORDER, BASE_FAINT, iconPickerRules } from './project-new-style.ts'
import { T } from '../styles.ts'

const S = '[data-project-surface]'
const { border: BORDER, faint: FAINT, accent: ACCENT, accentSoft: ACCENT_SOFT, panel2: PANEL_2, panel3: PANEL_3 } = SPLIT
const MONO = '"Cascadia Code", Consolas, monospace'
const DANGER = `color-mix(in srgb, ${T.error} 68%, ${T.secondary})`

const rules: readonly string[] = [
  // 整面：左栏 268px + 主栏（基线 .split-surface）。
  `${S} { display: grid; grid-template-columns: 268px minmax(0, 1fr); width: 100%; height: 100%; min-height: 0; overflow: hidden; color: ${T.label}; }`,
  ...splitListRules(S),
  // 左栏头：「项目 N 个」+ 归档视图切换（F012 FR-011，基线没画，同「＋」的 24px 方钮）+「＋」。
  `${S} .sp-head { grid-template-columns: minmax(0, 1fr) auto auto; gap: 6px; }`,
  // F042 FR-010 返修 3：两个方钮照基线——图标取 label-tertiary、边框取基线 --border（.06），图标 14px 线框、描边 1.7。
  `${S} .sp-head > button { border-color: ${BASE_BORDER}; color: ${T.tertiary}; font-size: 16px; line-height: 1; cursor: pointer; }`,
  `${S} .sp-head > button svg { width: 14px; height: 14px; fill: none; stroke: currentColor; stroke-width: 1.7; stroke-linecap: round; stroke-linejoin: round; }`,
  `${S} .sp-head > button:hover { background: ${PANEL_3}; color: ${T.label}; }`,
  `${S} .sp-head > button[aria-pressed="true"] { border-color: ${ACCENT}; color: ${ACCENT}; }`,
  `${S} .sp-item:has(> .scope-symbol) { grid-template-columns: 26px minmax(0, 1fr); }`,
  // F042 FR-006：左栏 git 副行（基线 VS-26 [data-project-git]，读取超时黄字）。
  `${S} .sp-item small + small { margin-top: 1px; }`,
  `${S} .sp-item small[data-project-git="timeout"] { color: ${T.warnLabel}; }`,
  `${S} .scope-symbol { display: grid; place-items: center; width: 26px; height: 26px; box-sizing: border-box; border: 1px solid transparent; border-radius: 6px; background: ${PANEL_3}; color: ${T.label}; font-size: 11px; font-weight: 700; line-height: 1; }`,
  // 新建项目表单（基线 .project-new，粘贴路径）。
  `${S} .project-new { display: flex; flex-direction: column; gap: 8px; padding: 8px 12px; }`,
  // 表单件（基线 .fm-field / .fm-actions / .primary-button / .pane-action / .fm-hint）。
  `${S} .fm-field { display: grid; gap: 6px; }`,
  `${S} .fm-field > span { color: ${FAINT}; font-size: 11px; font-weight: 500; }`,
  `${S} .fm-field input, ${S} .fm-field textarea { display: block; width: 100%; box-sizing: border-box; padding: 7px 10px; border: 1px solid ${BORDER}; border-radius: 8px; background: ${T.layer1}; color: ${T.label}; font: inherit; font-size: 13px; line-height: 1.6; outline: none; }`,
  `${S} .fm-field textarea { resize: vertical; }`,
  `${S} .fm-field input:focus, ${S} .fm-field textarea:focus { border-color: ${ACCENT}; }`,
  `${S} .fm-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }`,
  `${S} .primary-button { height: 30px; padding: 0 12px; border: 1px solid ${BORDER}; border-radius: 8px; background: ${T.layer1}; color: ${T.label}; font: inherit; font-size: 12px; font-weight: 500; white-space: nowrap; cursor: pointer; }`,
  `${S} .pane-action { height: 25px; padding: 0 10px; border: 1px solid ${BORDER}; border-radius: 6px; background: ${T.layer1}; color: ${T.secondary}; font: inherit; font-size: 12px; white-space: nowrap; cursor: pointer; }`,
  `${S} .primary-button:hover, ${S} .pane-action:hover { background: ${PANEL_3}; color: ${T.label}; }`,
  `${S} .primary-button:disabled, ${S} .pane-action:disabled { opacity: 0.5; cursor: default; }`,
  `${S} .fm-hint { display: block; margin: 2px 0 0; color: ${FAINT}; font-size: 11px; line-height: 1.7; }`,
  `${S} .fm-hint.error { color: ${T.error}; }`,
  // 主栏：pane-bar（tab 在左、项目名在右）→ 正文（基线 .project-main / .pane-bar / .pane-tabs / .pane-task）。
  `${S} .sp-main.project-main { display: grid; grid-template-rows: auto minmax(0, 1fr); min-width: 0; min-height: 0; }`,
  `${S} .pane-bar { display: grid; grid-template-columns: auto minmax(0, 1fr); align-items: center; gap: 16px; padding: 10px 20px 0 16px; border-bottom: 1px solid ${BORDER}; background: ${T.layer1}; }`,
  `${S} .pane-tabs { display: flex; gap: 2px; }`,
  `${S} .pane-tabs button { display: flex; align-items: center; gap: 6px; height: 34px; padding: 0 12px; border: 0; border-bottom: 2px solid transparent; background: transparent; color: ${T.secondary}; font: inherit; font-size: 13px; cursor: pointer; }`,
  `${S} .pane-tabs button.active { border-bottom-color: ${ACCENT}; color: ${T.label}; font-weight: 500; }`,
  `${S} .pane-tabs button[aria-disabled="true"] { color: ${T.caption}; cursor: not-allowed; }`,
  // F042：页头 tab 组 → 身份 → 刷新（基线 .project-bar）。
  `${S} .pane-bar.project-bar { grid-template-columns: auto minmax(0, 1fr) auto; column-gap: 8px; }`,
  `${S} .project-bar > .tt-icon { align-self: center; margin-bottom: 4px; }`,
  `${S} .pane-task { display: flex; align-items: center; justify-content: flex-end; gap: 7px; min-width: 0; margin: 0; }`,
  `${S} .pane-task > .scope-symbol { width: 24px; height: 24px; font-weight: 750; }`,
  `${S} .pane-task > strong { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; font-weight: 650; }`,
  // 读取中 / 失败 / 空态（F012 US-001，基线没画；与运行时面 .rt-state 同口径）。
  `${S} .pj-state { margin: 16px 20px; color: ${FAINT}; font-size: 12px; }`,
  `${S} .pj-state.error { color: ${T.error}; }`,
  // F042 FR-010 返修：空态照基线居中的 .empty-feature（还没有项目 + 说明 + 新建项目）。
  `${S} .empty-feature { min-height: 390px; display: grid; place-items: center; align-content: center; text-align: center; }`,
  // BUG-20261112002：主栏是 auto + 1fr 两行网格，空态是唯一子元素，跨满两行才在主栏中间（否则落进 auto 行、贴在上方）。
  `${S} .sp-main.project-main > .empty-feature { grid-row: 1 / -1; }`,
  `${S} .empty-feature h2 { margin: 13px 0 7px; font-size: 16px; font-weight: 600; }`,
  `${S} .empty-feature p { max-width: 480px; margin: 0 0 17px; color: ${T.secondary}; font-size: 12px; line-height: 1.6; }`,
  `${S} .empty-feature > button { padding: 7px 10px; border: 1px solid ${T.border2}; border-radius: 6px; background: ${T.bg}; color: ${T.label}; font: inherit; font-size: 11px; cursor: pointer; box-shadow: 0 1px 2px color-mix(in oklch, ${T.label} 4%, transparent); }`,
  `${S} .empty-feature > button:hover { background: ${PANEL_3}; }`,
  // 文件 tab：左树 290px + 预览（基线 .project-pane.files / .file-tree / .tree-* / .file-main / .fv-*）。
  `${S} .project-pane { min-height: 0; overflow: auto; }`,
  `${S} .project-pane.files { display: grid; grid-template-columns: 290px minmax(0, 1fr); height: 100%; overflow: hidden; }`,
  `${S} .file-tree { min-height: 0; overflow: auto; padding-top: 10px; border-right: 1px solid ${BORDER}; }`,
  `${S} .tree-roots { display: flex; flex-wrap: wrap; gap: 6px; padding: 0 12px 8px; }`,
  `${S} .tree-roots > button { height: 22px; padding: 0 9px; border: 1px solid ${BORDER}; border-radius: 11px; background: transparent; color: ${T.secondary}; font: inherit; font-size: 11px; cursor: pointer; }`,
  `${S} .tree-roots > button[aria-pressed="true"] { border-color: transparent; background: ${ACCENT_SOFT}; color: ${ACCENT}; }`,
  `${S} .tree-toolbar { display: flex; align-items: center; gap: 2px; padding: 0 4px 6px; }`,
  `${S} .tt-icon { display: inline-flex; flex: none; align-items: center; justify-content: center; width: 28px; height: 25px; padding: 0; border: 0; border-radius: 6px; background: transparent; color: ${FAINT}; cursor: pointer; }`,
  `${S} .tt-icon:hover { background: ${PANEL_3}; color: ${T.label}; }`,
  `${S} .tt-icon svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.7; stroke-linecap: round; stroke-linejoin: round; }`,
  // F042 FR-010 返修 5a：树工具栏两个图标钮照基线——钮仍 28×25，左右 10px 内边距把图标收到 8px，颜色取基线 --faint（页头刷新钮不受影响）。
  `${S} .tree-toolbar .tt-icon { padding: 0 10px; color: ${BASE_FAINT}; }`,
  `${S} .tree-toolbar .tt-icon svg { width: 8px; height: 8px; }`,
  `${S} .tree-toolbar .tt-icon:hover { color: ${T.label}; }`,
  `${S} .tr-search { display: inline-flex; flex: 1 1 90px; align-items: center; gap: 6px; min-width: 0; height: 28px; box-sizing: border-box; margin-left: 4px; padding: 0 10px; border: 1px solid ${BORDER}; border-radius: 13px; color: ${FAINT}; font-size: 12px; }`,
  `${S} .tr-search > input { flex: 1 1 auto; width: 100%; min-width: 0; padding: 1px 2px; border: 0; background: transparent; color: ${T.label}; font: inherit; font-size: 12px; outline: none; }`,
  `${S} .tree { display: grid; padding: 0 8px 12px; }`,
  `${S} .tree-node { display: grid; grid-template-columns: 13px 15px minmax(0, 1fr) auto; align-items: center; gap: 4px; width: 100%; box-sizing: border-box; padding: 4px 6px 4px calc(6px + var(--tn-depth, 0) * 14px); border: 0; border-radius: 5px; background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer; }`,
  `${S} .tree-node:hover { background: ${PANEL_3}; }`,
  `${S} .tree-node.selected { background: ${ACCENT_SOFT}; }`,
  `${S} .tree-node:disabled { color: ${FAINT}; cursor: not-allowed; }`,
  `${S} .tree-node:disabled:hover { background: transparent; }`,
  `${S} .tn-twisty { color: ${FAINT}; font-size: 10px; }`,
  `${S} .tn-icon { font-size: 11px; opacity: 0.85; }`,
  `${S} .tn-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; }`,
  `${S} .tree-node.dir .tn-name { font-weight: 600; }`,
  // F042 FR-006：改动标记靠右（基线 .tn-badge：M 修改 / A 新增 / D 删除 / U 未跟踪，祖先目录打点）。
  `${S} .tn-badge { grid-column: 4; justify-self: end; min-width: 15px; padding: 0; border-radius: 3px; font-family: ${MONO}; font-size: 11px; font-weight: 700; line-height: 14px; text-align: center; }`,
  `${S} .tn-badge.m { background: color-mix(in oklch, ${ACCENT} 18%, transparent); color: ${ACCENT}; }`,
  `${S} .tn-badge.a { background: color-mix(in oklch, ${T.success} 18%, transparent); color: ${T.success}; }`,
  `${S} .tn-badge.d { background: color-mix(in oklch, ${T.error} 18%, transparent); color: ${T.error}; }`,
  `${S} .tn-badge.u { background: ${PANEL_3}; color: ${T.secondary}; }`,
  `${S} .tn-badge.dot { width: 6px; min-width: 6px; height: 6px; margin-right: 4px; border-radius: 50%; background: ${ACCENT}; }`,
  `${S} .tt-icon[aria-pressed="true"] { background: ${ACCENT_SOFT}; color: ${ACCENT}; }`,
  `${S} .tree-status { padding: 4px 6px 4px calc(38px + var(--tn-depth, 0) * 14px); color: ${FAINT}; font-size: 11px; }`,
  `${S} .tree-status.error { color: ${T.error}; }`,
  `${S} .file-main { display: grid; grid-template-rows: minmax(0, 1fr); min-width: 0; min-height: 0; overflow: hidden; }`,
  `${S} .file-view { display: grid; grid-template-rows: auto minmax(0, 1fr); min-height: 0; }`,
  `${S} .fv-bar { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 16px; padding: 13px 20px; border-bottom: 1px solid ${BORDER}; background: ${PANEL_2}; }`,
  `${S} .fv-bar > p { margin: 0; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }`,
  `${S} .fv-bar code { font-family: ${MONO}; font-size: 13px; font-weight: 600; }`,
  `${S} .fv-bar small { margin-left: 10px; color: ${FAINT}; font-size: 11px; }`,
  `${S} .fv-actions { display: flex; gap: 6px; }`,
  `${S} .fv-actions > button { height: 25px; padding: 0 10px; border: 1px solid ${BORDER}; border-radius: 6px; background: ${T.layer1}; color: ${T.secondary}; font: inherit; font-size: 12px; cursor: pointer; }`,
  `${S} .fv-actions > button:hover { background: ${PANEL_3}; color: ${T.label}; }`,
  `${S} .fv-body { min-height: 0; overflow: auto; }`,
  `${S} .fv-body.code { padding: 12px 0 40px; font: 12px/1.85 ${MONO}; }`,
  `${S} .cl { display: grid; grid-template-columns: 54px 18px minmax(0, 1fr); }`,
  `${S} .cl .ln { padding-right: 12px; color: ${FAINT}; font-size: 12px; text-align: right; user-select: none; }`,
  `${S} .cl .sg { color: ${FAINT}; text-align: center; user-select: none; }`,
  `${S} .cl .ct { padding-right: 20px; white-space: pre-wrap; overflow-wrap: anywhere; }`,
  // F042 FR-006：源码视图相对 HEAD 着色（基线 .cl.add / .cl.mod），删除处行间红线 +「−N」，悬停 / 聚焦看被删内容（.cl-del）。
  `${S} .cl.add { background: color-mix(in oklch, ${T.success} 12%, transparent); }`,
  `${S} .cl.add .sg { color: ${T.success}; }`,
  `${S} .cl.mod { background: color-mix(in oklch, ${ACCENT} 10%, transparent); }`,
  `${S} .cl.mod .sg { color: ${ACCENT}; }`,
  `${S} .cl-del { position: relative; height: 0; margin-left: 54px; border-top: 2px solid ${T.error}; outline: none; }`,
  `${S} .cl-del-mark { position: absolute; top: -8px; left: 0; padding: 0 3px; border-radius: 3px; background: ${T.error}; color: var(--dsw-alias-label-primary-inverted); font-size: 9px; line-height: 14px; cursor: default; }`,
  `${S} .cl-del-text { position: absolute; top: 4px; left: 18px; z-index: 2; display: none; margin: 0; padding: 6px 10px; border: 1px solid ${T.border2}; border-radius: 6px; background: ${T.layer1}; color: ${T.error}; font: inherit; text-decoration: line-through; white-space: pre; box-shadow: 0 8px 24px color-mix(in oklch, ${T.label} 14%, transparent); }`,
  `${S} .cl-del:hover .cl-del-text, ${S} .cl-del:focus .cl-del-text { display: block; }`,
  // BUG-20261112003：正文限宽 780px 用右内边距做，滚动容器本身铺满预览区（滚动条贴边，与代码预览一致）。
  `${S} .fv-body.md { box-sizing: border-box; padding: 26px max(24px, calc(100% - 756px)) 60px 24px; font-size: 14px; line-height: 1.85; overflow-wrap: anywhere; }`,
  `${S} .fv-body.md h1 { margin: 0 0 14px; font-size: 21px; letter-spacing: -0.015em; }`,
  `${S} .fv-body.md h2 { margin: 26px 0 8px; font-size: 14px; }`,
  `${S} .fv-body.md p { margin: 0 0 12px; color: ${T.secondary}; }`,
  `${S} .fv-body.md ol, ${S} .fv-body.md ul { margin: 0 0 12px; padding-left: 22px; color: ${T.secondary}; }`,
  `${S} .fv-body.md li { margin-bottom: 6px; }`,
  `${S} .fv-body.md code { padding: 1px 5px; border-radius: 4px; background: ${PANEL_3}; font-family: ${MONO}; font-size: 13px; }`,
  // F042 FR-007：复制降级提示、Markdown 退回源码视图的说明（预览头下一行）。
  `${S} .file-view:has(> .fv-note) { grid-template-rows: auto auto minmax(0, 1fr); }`,
  `${S} .file-view:has(> .fv-note ~ .fv-note) { grid-template-rows: auto auto auto minmax(0, 1fr); }`,
  `${S} .fv-note { margin: 0; padding: 6px 20px; border-bottom: 1px solid ${BORDER}; color: ${T.warnLabel}; font-size: 12px; }`,
  `${S} .fv-empty { margin: 16px 20px; color: ${FAINT}; font-size: 12px; }`,
  `${S} .fv-empty.error { color: ${T.error}; }`,
  // 设置 tab：四段卡片（基线 .sp-form / .fm-sec / .fm-card / .fm-card-flush / .fm-danger）。
  `${S} .project-pane.sp-form { display: grid; align-content: start; gap: 26px; padding: 20px 24px 40px; }`,
  `${S} .fm-sec { display: grid; gap: 10px; }`,
  `${S} .fm-sec h2 { margin: 0; font-size: 13px; font-weight: 600; }`,
  `${S} .fm-card { display: grid; gap: 16px; padding: 16px; border: 1px solid ${BORDER}; border-radius: 12px; background: ${T.layer1}; }`,
  `${S} .fm-card.fm-note > p { margin: 16px 0; font-size: 16px; }`,
  `${S} .fm-card-flush { gap: 16px; padding: 0; overflow: hidden; }`,
  `${S} .fm-card-flush > .fm-hint, ${S} .fm-card-flush > .project-new, ${S} .fm-card-flush > .repo-locked { margin: 0; padding: 0 16px 14px; }`,
  `${S} .pane-h-row.project-settings-section-head { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; }`,
  `${S} .data-list { display: grid; }`,
  `${S} .project-repo-list .dl-head, ${S} .project-repo-list .dl-row { display: grid; grid-template-columns: minmax(120px, 0.8fr) minmax(200px, 1.4fr) 76px 150px 88px 60px; align-items: center; gap: 14px; padding: 9px 14px; }`,
  `${S} .dl-head { border-bottom: 1px solid ${BORDER}; background: ${PANEL_2}; color: ${FAINT}; font-size: 11px; letter-spacing: 0.04em; }`,
  `${S} .dl-row { border-top: 1px solid ${BORDER}; font-size: 12px; line-height: 1.6; }`,
  `${S} .dl-title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; font-weight: 600; }`,
  `${S} .dl-dim { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: ${FAINT}; font-size: 11px; }`,
  `${S} .dl-dim code { font-family: ${MONO}; font-size: 11px; }`,
  `${S} .dl-act { display: flex; justify-content: flex-end; gap: 5px; }`,
  `${S} .dl-act .pane-action { height: 22px; padding: 0 9px; border-radius: 11px; font-size: 11px; }`,
  `${S} .pill { display: inline-flex; align-items: center; padding: 3px 7px; border-radius: 10px; font-size: 11px; white-space: nowrap; }`,
  `${S} .pill.success { background: var(--dsw-alias-state-success-tertiary); color: ${T.success}; }`,
  `${S} .pill.warn { background: ${T.warnBg}; color: ${T.warnLabel}; }`,
  `${S} .fm-danger { grid-template-columns: minmax(0, 1fr) auto; align-items: center; border-color: color-mix(in oklch, ${T.error} 39%, transparent); }`,
  `${S} .fm-danger > p { margin: 0; font-size: 13px; line-height: 1.6; }`,
  // F042 FR-010 返修 7：按钮红照基线 --danger（#c0392b，没有同值 dsh alias）：state-error-primary 与 label-secondary 68 / 32 混出，比纯 error 暗一档。
  `${S} .danger-button { height: 33px; padding: 0 14px; border: 1px solid ${DANGER}; border-radius: 8px; background: ${DANGER}; color: var(--dsw-alias-label-primary-inverted); font: inherit; font-size: 12px; white-space: nowrap; cursor: pointer; }`,
  `${S} .danger-button:disabled { opacity: 0.5; cursor: default; }`,
  // F042 FR-009：项目图标（左栏行与页头的 .scope-symbol.emoji、设置 tab 的图标选择）。
  `${S} .scope-symbol.emoji { font-size: 14px; font-weight: 400; }`,
  ...iconPickerRules(`${S} .sp-form`),
]

export const PROJECT_CSS = rules.join('\n')
