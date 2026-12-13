/**
 * BUG-20261109002 —— 新建项目对话框的样式。对话框经 dsh `Modal` 挂到 body 上，不在 `[data-project-surface]` 里，所以单独一份、挂在
 * `[data-project-dialog]` 下（F042：新建项目、添加参考仓、改主目录三个对话框共用）；表单件沿用项目面的基线类（`.fm-field` / `.fm-hint` /
 * `.pane-action`），目录浏览参考 Clowder 的内嵌浏览器；最近目录照基线 VS-26（`.dir-recent` / `.dir-entry.recent`）。只用 dsh 语义 token。
 * @module @qiaozhi/orkest-core-ui/client/views/project/project-new-style
 */
import { SPLIT } from '../split-surface-style.ts'
import { T } from '../styles.ts'

/**
 * F042 FR-010 返修：基线 `tokens.css` 里没有同值 dsh alias 的三个颜色，用相邻两档 dsh token 混出（不写色值）：
 * `--border`（浅色黑 .06，介于 `border-l1` .04 与 `border-l2` .10）、`--border-strong`（.14，介于 `border-l3` .12 与 `border-l4` .16）、
 * `--faint`（`neutral-bluish-500`，介于 `label-tertiary` 与 `label-caption`）。
 */
export const BASE_BORDER = 'color-mix(in srgb, var(--dsw-alias-border-l1) 67%, var(--dsw-alias-border-l2))'
export const BASE_BORDER_STRONG = 'color-mix(in srgb, var(--dsw-alias-border-l3) 50%, var(--dsw-alias-border-l4))'
export const BASE_FAINT = `color-mix(in srgb, ${T.tertiary} 50%, ${T.caption})`

const S = '[data-project-dialog]'
const { border: BORDER, faint: FAINT, accent: ACCENT, accentSoft: ACCENT_SOFT, panel2: PANEL_2, panel3: PANEL_3 } = SPLIT
const MONO = '"Cascadia Code", Consolas, monospace'

/** F042 FR-009：图标选择（基线 VS-26 .project-icon-picker / .project-icon-options / .project-name-row / .fm-avatar），新建对话框与设置 tab 共用。 */
export function iconPickerRules(S: string): readonly string[] {
  return [
    `${S} .scope-symbol { display: inline-grid; place-items: center; flex: none; width: 26px; height: 26px; box-sizing: border-box; border: 1px solid transparent; border-radius: 6px; background: ${PANEL_3}; color: ${T.label}; font-size: 11px; font-weight: 700; line-height: 1; }`,
    `${S} .scope-symbol.emoji { font-size: 14px; font-weight: 400; }`,
    `${S} .fm-avatar { display: flex; align-items: center; gap: 14px; }`,
    // F042 FR-010 返修 1：设置卡的预览方块照基线 24px（底色同 .scope-symbol 的 panel-3）；新建对话框名称左边的方块仍是 36px。
    `${S} .fm-avatar > .scope-symbol { width: 24px; height: 24px; }`,
    // BUG-20261112004：新建对话框名称左边的方块是按钮，点开图标选择的弹出面板（.project-icon-pop，贴在名称行下方、浮在表单上）。
    `${S} .project-name-row { position: relative; display: grid; grid-template-columns: auto minmax(0, 1fr); align-items: center; gap: 8px; }`,
    `${S} .project-name-row > input[type="text"] { min-width: 0; }`,
    `${S} .project-name-row > button { display: grid; width: 36px; height: 36px; padding: 0; border: 1px solid transparent; border-radius: 6px; background: transparent; cursor: pointer; }`,
    `${S} .project-name-row > button:hover, ${S} .project-name-row > button[aria-expanded="true"] { border-color: ${ACCENT}; }`,
    `${S} .project-name-row > button > .scope-symbol { width: 100%; height: 100%; font-size: 12px; }`,
    `${S} .project-name-row > button > .scope-symbol.emoji { font-size: 18px; }`,
    `${S} .project-icon-pop { position: absolute; top: calc(100% + 6px); left: 0; z-index: 3; width: min(400px, 100%); border-radius: 10px; background: ${T.layer1}; box-shadow: 0 8px 24px color-mix(in oklch, ${T.label} 14%, transparent); }`,
    `${S} .project-icon-picker { display: grid; gap: 8px; padding: 10px; border: 1px solid ${BORDER}; border-radius: 10px; background: ${PANEL_2}; }`,
    `${S} .project-icon-options { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; }`,
    `${S} .project-icon-options > .pane-action { margin-left: auto; }`,
    `${S} .project-icon-options > button:not(.pane-action) { width: 30px; height: 30px; padding: 0; border: 1px solid transparent; border-radius: 6px; background: transparent; font-size: 16px; cursor: pointer; }`,
    `${S} .project-icon-options > button:not(.pane-action):hover, ${S} .project-icon-options > button[aria-pressed="true"] { border-color: ${ACCENT}; background: ${ACCENT_SOFT}; }`,
    // 粘贴框照基线与其它输入框同高（7px 10px、13px / 1.6，约 37px），边框取基线 --border。
    `${S} .project-icon-picker > input[type="text"] { display: block; width: 100%; box-sizing: border-box; padding: 7px 10px; border: 1px solid ${BASE_BORDER}; border-radius: 8px; background: ${T.layer1}; color: ${T.label}; font: inherit; font-size: 13px; line-height: 1.6; outline: none; }`,
    `${S} .project-icon-picker > input[type="text"]:focus { border-color: ${ACCENT}; }`,
    `${S} .project-icon-picker .fm-hint.error { margin: 0; }`,
  ]
}

const rules: readonly string[] = [
  `${S} { display: grid; gap: 14px; color: ${T.label}; }`,
  `${S} .fm-field { display: grid; gap: 6px; }`,
  // F042 FR-010 返修 8：字段标签照基线 .ad-field > span（12px、600、--muted = label-secondary），输入框边框取基线 --border-strong。
  `${S} .fm-field > span { color: ${T.secondary}; font-size: 12px; font-weight: 600; }`,
  `${S} .fm-field > span > em { color: ${T.error}; font-style: normal; margin-left: 2px; }`,
  `${S} .fm-field input[type="text"], ${S} .fm-field textarea, ${S} .dir-tools > input[type="text"] { display: block; width: 100%; box-sizing: border-box; padding: 7px 10px; border: 1px solid ${BASE_BORDER_STRONG}; border-radius: 8px; background: ${T.layer1}; color: ${T.label}; font: inherit; font-size: 13px; line-height: 1.6; outline: none; }`,
  `${S} .fm-field input[type="text"]:focus, ${S} .fm-field textarea:focus, ${S} .dir-tools > input[type="text"]:focus { border-color: ${ACCENT}; }`,
  `${S} .fm-hint { display: block; margin: 0; color: ${FAINT}; font-size: 11px; line-height: 1.7; }`,
  `${S} .fm-hint.error { color: ${T.error}; }`,
  `${S} .fm-hint.warn { color: ${T.warnLabel}; font-size: 12px; }`,
  `${S} .dir-picker { display: grid; gap: 14px; }`,
  // BUG-20261112004（clowder 切换式）：「最近目录」与目录浏览二选一，占同一块固定高度（矮窗口按视口收，对话框本身不出滚动条），
  // 长列表只在区内滚动。高度随视口：对话框上下各留 60px，名称 / 描述 / 机器说明行 / 选中卡片约占 584px，余下给目录区，120～240px。
  // BUG-20261201001：机器说明与切换钮同一行（取代原先目录区下方的路径行），别的电脑上打开的提示也在这一行；选中卡片多一行（所在机器与目录名同行、
  // 完整路径另起一行）。1280×720 实测固定部分约 382px、对话框内容区上限约 522px，目录区 136px：面包屑与工具行之外露出两行以上目录。
  `${S} .dir-view { display: grid; grid-template-rows: minmax(0, 1fr); height: clamp(120px, calc(100vh - 584px), 240px); border: 1px solid ${BORDER}; border-radius: 10px; overflow: hidden; background: ${T.layer1}; }`,
  `${S} .dir-picker:not([data-project-new-mode="browse"]) .dir-view { height: auto; max-height: clamp(120px, calc(100vh - 584px), 240px); }`,
  `${S} .pane-action { height: 28px; padding: 0 10px; border: 1px solid ${BORDER}; border-radius: 6px; background: ${T.layer1}; color: ${T.secondary}; font: inherit; font-size: 12px; white-space: nowrap; cursor: pointer; }`,
  `${S} .pane-action:hover { background: ${PANEL_3}; color: ${T.label}; }`,
  `${S} .pane-action:disabled { opacity: 0.5; cursor: default; }`,
  // 目录浏览（面包屑 + 子目录列表 + 工具行），参考 Clowder DirectoryBrowser。
  `${S} .dir-browser { display: grid; grid-template-rows: auto minmax(0, 1fr) auto; min-height: 0; }`,
  `${S} .dir-crumbs { display: flex; flex-wrap: wrap; align-items: center; gap: 2px; padding: 7px 10px; border-bottom: 1px solid ${BORDER}; background: ${PANEL_2}; font-size: 12px; }`,
  `${S} .dir-crumbs button { padding: 1px 5px; border: 0; border-radius: 4px; background: transparent; color: ${T.secondary}; font: inherit; cursor: pointer; }`,
  `${S} .dir-crumbs button:hover { background: ${PANEL_3}; color: ${T.label}; }`,
  `${S} .dir-crumbs button[aria-current="location"] { color: ${T.label}; font-weight: 600; }`,
  `${S} .dir-crumbs > i { color: ${FAINT}; font-style: normal; }`,
  `${S} .dir-list { min-height: 0; overflow: auto; padding: 4px; }`,
  `${S} .dir-entry { display: grid; grid-template-columns: 18px minmax(0, 1fr); align-items: center; gap: 6px; width: 100%; box-sizing: border-box; padding: 5px 8px; border: 0; border-radius: 6px; background: transparent; color: inherit; font: inherit; font-size: 13px; text-align: left; cursor: pointer; }`,
  `${S} .dir-entry:hover { background: ${PANEL_3}; }`,
  `${S} .dir-entry > span:last-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }`,
  `${S} .dir-entry.hidden-entry { color: ${FAINT}; }`,
  `${S} .dir-entry:disabled { color: ${FAINT}; cursor: not-allowed; }`,
  `${S} .dir-entry:disabled:hover { background: transparent; }`,
  // 最近目录（基线 VS-26 .dir-recent / .dir-entry.recent：名称 + ~ 缩写路径，失效或冲突的置灰写原因）；标题条与浏览的面包屑条同高同底色。
  `${S} .dir-recent { display: grid; grid-template-rows: auto minmax(0, 1fr); min-height: 0; }`,
  `${S} .dir-recent-h { margin: 0; padding: 7px 10px; border-bottom: 1px solid ${BORDER}; background: ${PANEL_2}; color: ${T.secondary}; font-size: 12px; line-height: 1.5; }`,
  `${S} .dir-entry.recent { grid-template-columns: 18px minmax(0, 1fr) auto; padding-top: 3px; padding-bottom: 3px; }`,
  `${S} .dir-entry.recent > span:nth-child(2) { display: flex; align-items: baseline; gap: 8px; min-width: 0; overflow: hidden; }`,
  `${S} .dir-entry.recent small { overflow: hidden; color: ${FAINT}; font-size: 11px; text-overflow: ellipsis; white-space: nowrap; }`,
  // F042 FR-010 返修 9：失效原因照基线灰色（--faint），不用警示色。
  `${S} .dir-entry.recent > .dir-recent-why { color: ${BASE_FAINT}; }`,
  `${S} .dir-note { padding: 8px 10px; color: ${FAINT}; font-size: 12px; }`,
  `${S} .dir-note.error { color: ${T.error}; }`,
  `${S} .dir-tools { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 6px 8px; border-top: 1px solid ${BORDER}; background: ${PANEL_2}; font-size: 12px; }`,
  `${S} .dir-tools > label { display: inline-flex; align-items: center; gap: 5px; margin-left: auto; color: ${T.secondary}; cursor: pointer; }`,
  `${S} .dir-tools > input[type="text"] { flex: 1 1 140px; width: auto; padding: 3px 8px; font-size: 12px; }`,
  // 「显示隐藏文件夹」复选框（基线 index.html 的 `.dir-tools > label > input[type="checkbox"]`）：基线只给 label 写了规则，复选框照基线
  // 其它复选框（`.fm-toggle` / `.dl-check input[type="checkbox"]`）的强调色（F042-CODE-004：此前靠 `.dir-tools > input[type="text"]` 误判为已覆盖）
  `${S} .dir-tools > label > input[type="checkbox"] { accent-color: ${ACCENT}; }`,
  // BUG-20261201001：没有路径输入框；目录区上方一行：左边机器说明，右边「Windows 盘」入口与切换钮 / 「选择目录…」；
  // 浏览器在别的电脑上时同一行接一句短提示（警示色），完整解释在悬停提示。
  `${S} .dir-head-row { display: flex; align-items: center; gap: 8px; min-height: 28px; }`,
  `${S} .dir-host-title { display: flex; flex: 1 1 auto; align-items: center; gap: 6px; min-width: 0; margin: 0; overflow: hidden; color: ${T.secondary}; font-size: 12px; line-height: 1.6; white-space: nowrap; }`,
  `${S} .dir-actions { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 8px; }`,
  `${S} .dir-drives { display: inline-flex; align-items: center; gap: 4px; }`,
  `${S} .dir-drives > small { margin-right: 2px; color: ${FAINT}; font-size: 11px; }`,
  `${S} .dir-drives > .pane-action { min-width: 34px; padding: 0 6px; font-family: ${MONO}; }`,
  `${S} .dir-host-remote { overflow: hidden; color: ${T.warnLabel}; text-overflow: ellipsis; }`,
  // 选中卡片（multica：目录名加粗、完整路径等宽小字可折行、所在机器、清除）+ 检查结果（Multica 的选中即校验）。
  `${S} .dir-selected { display: grid; gap: 4px; padding: 10px 12px; border-radius: 10px; background: ${ACCENT_SOFT}; font-size: 12px; line-height: 1.6; }`,
  `${S} .dir-selected > p { margin: 0; }`,
  `${S} .dir-card-head { display: grid; grid-template-columns: 18px minmax(0, 1fr) auto; align-items: start; gap: 6px; }`,
  `${S} .dir-card-text { display: grid; min-width: 0; }`,
  `${S} .dir-card-title { display: flex; align-items: baseline; gap: 8px; min-width: 0; }`,
  `${S} .dir-card-title > b { overflow: hidden; font-size: 13px; font-weight: 600; text-overflow: ellipsis; white-space: nowrap; }`,
  `${S} .dir-card-title > small { flex: none; color: ${FAINT}; font-size: 11px; }`,
  `${S} .dir-selected code { font-family: ${MONO}; font-size: 12px; overflow-wrap: anywhere; }`,
  `${S} .dir-card-clear { height: 24px; padding: 0 8px; font-size: 11px; }`,
  `${S} .dir-line { display: grid; grid-template-columns: 14px minmax(0, 1fr); gap: 6px; color: ${T.secondary}; }`,
  `${S} .dir-line.warn { color: ${T.warnLabel}; }`,
  `${S} .dir-line.block { color: ${T.error}; }`,
  ...iconPickerRules(S),
  `${S} .project-icon-picker > input[type="text"] { border-color: ${BASE_BORDER_STRONG}; }`,
  `${S} .project-icon-picker > input[type="text"]:focus { border-color: ${ACCENT}; }`,
  ...shellRules(),
]

/**
 * F042 FR-010 返修 8：新建项目对话框外壳照基线 `.command-overlay.center` + `.remove-dialog`（app.css 5321、7164、10239–10246）。
 * 外壳仍是 dsh `Modal`（遮罩、Escape、嵌套弹窗只关上层、初始焦点都由它管），这里只按结构覆盖它的样式：卡片（`className` 带
 * `project-new-modal`）→ 内容区（`orkest-modal-content`：标题行 + 正文）+ 底栏；dsh 的类名是 CSS module 散列，按位置与 `data-*` 选。
 * 弹窗上下各留 60px（基线 `max-height: calc(100vh - 120px)`），遮罩模糊 2px；标题 650 粗；关闭钮带边框的 26px 方钮；
 * 底栏右对齐、间距 8px，「取消」细边透明钮、「创建项目」深底主按钮（30px 高、13px）。
 */
function shellRules(): readonly string[] {
  const M = '[role="dialog"].project-new-modal'
  const ROOT = `[role="presentation"]:has(> ${M})`
  const HEAD = `${M} > .orkest-modal-content > div:first-child`
  return [
    `${ROOT} { padding-top: max(60px, var(--dsh-frame-overlay-top, 0px)); padding-bottom: 60px; }`,
    `${ROOT} > [aria-hidden="true"] { backdrop-filter: blur(2px); }`,
    `${M} { gap: 12px; padding: 18px 20px 16px; border: 1px solid ${BASE_BORDER_STRONG}; border-radius: 12px; background: ${T.layer1}; }`,
    `${HEAD} { align-items: start; gap: 12px; padding: 0; }`,
    `${HEAD} > h2 { margin: 3px 0 0; font-size: 16px; font-weight: 650; line-height: normal; }`,
    `${HEAD} > button { width: 26px; height: 26px; border: 1px solid ${BASE_BORDER}; border-radius: 7px; background: transparent; color: ${T.secondary}; }`,
    `${HEAD} > button:hover { background: ${PANEL_3}; color: ${T.label}; }`,
    `${M} > .orkest-modal-content > div:last-child { margin-top: 12px; padding: 0; }`,
    `${M} > div:last-child:not(.orkest-modal-content) { justify-content: flex-end; gap: 8px; padding: 0; }`,
    `${M} [data-project-new-cancel], ${M} [data-project-new-submit] { height: 30px; padding: 0 14px; border: 1px solid ${BASE_BORDER}; border-radius: 8px; background: transparent; color: ${T.secondary}; font: inherit; font-size: 13px; line-height: normal; }`,
    `${M} [data-project-new-cancel]:hover:not(:disabled) { background: ${PANEL_3}; color: ${T.label}; }`,
    `${M} [data-project-new-submit] { border-color: ${T.label}; background: ${T.label}; color: ${T.bg}; }`,
    `${M} [data-project-new-submit]:hover:not(:disabled) { border-color: var(--dsw-alias-button-primary-hover); background: var(--dsw-alias-button-primary-hover); color: ${T.bg}; }`,
    // BUG-20261201001：矮屏让长路径横向滚动，给目录列表留出空间。
    `@media (max-height: 760px) {
      ${S} { gap: 10px; }
      ${S} .dir-picker { gap: 8px; }
      ${S} .dir-crumbs { flex-wrap: nowrap; }
      ${S} .dir-crumbs > * { flex: none; }
      ${S} .dir-crumbs, ${S} .dir-selected code { overflow-x: auto; scrollbar-width: thin; white-space: nowrap; }
      ${M} > .orkest-modal-content > div:last-child { margin-top: 8px; }
    }`,
  ]
}

export const PROJECT_NEW_CSS = rules.join('\n')
/** 传给新建项目对话框 dsh `Modal` 的类名：宽弹窗 + 基线外壳（{@link shellRules}）。 */
export const PROJECT_NEW_MODAL_CLASS = 'orkest-modal project-new-modal'
