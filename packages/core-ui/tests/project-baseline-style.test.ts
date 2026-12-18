/**
 * BUG-20261110003 —— 项目面照基线稿（`ui/v1.0/src/` 项目面 VS-26）：结构与样式不自造。
 * 断言落在三处：样式表（照搬基线 `.sp-*` / `.pane-*` / `.file-tree` / `.fv-*` / `.fm-*` / `.dl-*` 的生效值、只用 dsh token）、
 * 纯模型（左栏两字母符号、副标题缩写 ~/、代码预览按行）与视图源码结构（基线类名、没有手写内联布局与原生下拉）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import type { ProjectView } from '@qiaozhi/orkest-core-service/types'

import { codeLinesOf, projectSubtitleOf, scopeSymbolOf } from '../src/client/views/project/project-model.ts'
import { PROJECT_NEW_CSS } from '../src/client/views/project/project-new-style.ts'
import { PROJECT_CSS } from '../src/client/views/project/project-style.ts'
import { RUNTIME_CSS } from '../src/client/views/runtime/runtime-style.ts'
import { classUsageOf, colorViolationsOf, CONTROL_TAGS, controlClassKinds, outsideImportsOf, unstyledControlsOf } from './project-scan-support.ts'

const dir = new URL('../src/client/views/project/', import.meta.url)
const DIR = fileURLToPath(dir)
const read = (name: string): string => readFileSync(new URL(name, dir), 'utf8')
/** `views/project/**` 下的源文件（相对路径），递归。 */
const sources = (readdirSync(DIR, { recursive: true }) as string[]).filter(f => /\.tsx?$/u.test(f)).sort()
const views = sources.filter(f => f.endsWith('.tsx')).map(f => [f, read(f)] as const)

test('样式表照搬基线：左栏选中行、pane-bar 下划线强调色 tab、文件区 210px 树、卡片表单、代码仓数据表；只用 dsh token', () => {
  assert.match(PROJECT_CSS, /\.sp-item\.active \{[^}]*border-left-color/, '左栏选中行左侧强调边（基线 .sp-item.active）')
  assert.match(PROJECT_CSS, /\.pane-tabs button\.active \{[^}]*border-bottom-color: color-mix\(in srgb, var\(--dsw-alias-link\) 72%, var\(--dsw-alias-label-primary\)\)/, '选中 tab 是强调色下划线（基线 .pane-tabs button.active）')
  assert.match(PROJECT_CSS, /\.project-pane\.files \{[^}]*grid-template-columns: 210px/, '文件区左树 210px（基线 .project-pane.files）')
  assert.match(PROJECT_CSS, /\.tree-node \{[^}]*var\(--tn-depth\b/, '树节点按深度缩进（基线 .tree-node）')
  assert.match(PROJECT_CSS, /\.fm-card \{[^}]*border-radius: 12px/, '设置各段在卡片里（基线 .fm-card）')
  assert.match(PROJECT_CSS, /\.project-repo-list \.dl-row \{[^}]*grid-template-columns:/, '代码仓是数据表（基线 .project-repo-list）')
  assert.match(PROJECT_CSS, /\.danger-button \{/, '项目管理是危险操作卡（基线 .fm-danger / .danger-button）')
  assert.doesNotMatch(PROJECT_CSS, /#[0-9a-f]{3,6}\b|rgb\(/i, '不写色值')
  // 左栏 .sp-* 与运行时面共用同一份规则，不各写一遍
  const shared = /\.sp-item\.active \{[^}]*\}/
  assert.equal(PROJECT_CSS.match(shared)?.[0].replace('[data-project-surface]', 'S'), RUNTIME_CSS.match(shared)?.[0].replace('[data-runtime-surface]', 'S'))
})

test('左栏：两字母项目符号、副标题是缩写成 ~/ 的主目录，没有主目录写明', () => {
  assert.equal(scopeSymbolOf('Orkest'), 'OR')
  assert.equal(scopeSymbolOf('reference-app'), 'RA')
  assert.equal(scopeSymbolOf('my repo'), 'MR')
  assert.equal(scopeSymbolOf('项目甲'), '项')
  assert.equal(scopeSymbolOf(''), '?')
  const base = { project_id: 'p', title: 'Orkest', state: 'active', references: [] } as unknown as ProjectView
  assert.equal(projectSubtitleOf({ ...base, primary: { resolved_path: '/home/tester/projects/orkest' } } as unknown as ProjectView), '~/projects/orkest')
  assert.equal(projectSubtitleOf(base), '代码目录未绑定')
})

test('代码预览按行编号（基线 .cl / .ln / .ct），末尾换行不多出空行', () => {
  assert.deepEqual(codeLinesOf('a\nb\n'), [{ n: 1, text: 'a' }, { n: 2, text: 'b' }])
  assert.deepEqual(codeLinesOf(''), [{ n: 1, text: '' }])
})

test('视图结构：基线类名、没有手写下划线 tab 与内联布局、没有原生下拉', () => {
  const surface = read('project-surface.tsx') + read('project-icon.tsx') // F042 T016：项目徽标（.scope-symbol）拆到 project-icon.tsx
  for (const cls of ['sp-list', 'sp-head', 'sp-scroll', 'sp-item', 'sp-main project-main', 'pane-bar project-bar', 'pane-tabs', 'pane-task', 'scope-symbol']) assert.match(surface, new RegExp(`className=[{"\`][^"]*${cls}`), `项目面有 .${cls}`)
  assert.doesNotMatch(surface, /borderBottom: tab === key/, '不是手写的下划线 tab')
  assert.doesNotMatch(surface, /style=\{\{ \.\.\.column, width: 240/, '左栏不是手写宽度')
  const files = read('project-files-tab.tsx') + read('project-file-preview.tsx') // F042 T013：预览拆到 project-file-preview.tsx
  for (const cls of ['project-pane files', 'file-tree', 'tree-toolbar', 'tr-search', 'tree-node', 'tn-twisty', 'tn-name', 'file-main', 'fv-bar', 'fv-body']) assert.match(files, new RegExp(cls), `文件 tab 有 .${cls}`)
  const settings = read('project-settings-tab.tsx')
  for (const cls of ['project-pane sp-form', 'fm-sec', 'fm-card', 'fm-field', 'data-list project-repo-list', 'dl-head', 'dl-row', 'pill', 'fm-danger']) assert.match(settings, new RegExp(cls), `设置 tab 有 .${cls}`)
  for (const [name, src] of views) assert.doesNotMatch(src, /<select\b/, `${name} 不用原生 <select>`)
})

// ── F042 T005（`FR-004`、design §8）：项目视图静态扫描 ───────────────────────────────────────────────

/**
 * 登记表：原生控件必须带的基线类（或最近的带类祖先带的类）。每个类都必须在 `project-style.ts` / `project-new-style.ts` 里有**直接命中控件**的选择器：
 * `self` = 控件自带这个类即被命中（`.pane-action`）；`descendant` = `.类 <控件标签>`（`.fm-field input`、`.sp-head > button`）。
 * 容器类（如 `.sp-main`）两种都不是，不得进这张表（文档检视 Round 2 提示）。
 */
const PROJECT_CONTROL_CLASSES: ReadonlySet<string> = new Set([
  // 控件自带
  'pane-action', 'primary-button', 'danger-button', 'sp-item', 'tt-icon', 'tree-node', 'dir-entry',
  // 类 + 控件标签
  'fm-field', 'sp-head', 'pane-tabs', 'tree-roots', 'tr-search', 'fv-actions', 'dir-crumbs', 'dir-tools', 'project-icon-options', 'project-icon-picker', 'project-name-row', 'empty-feature',
])

/** 例外：控件按「文件 + 控件上的 data-* 锚点」认，必须写理由。 */
const PROJECT_CONTROL_EXCEPTIONS: readonly { readonly file: string; readonly anchor: string; readonly reason: string }[] = []

/** 项目视图从 `views/project/` 之外导入的本包值（`import type` 不算）：模块 → 允许的名字。 */
const OUTSIDE_IMPORTS: Readonly<Record<string, readonly string[]>> = {
  // F056 项目概览和任务列表共用状态文案及相对时间格式。
  'copy.ts': ['agoText', 'memberNameOf', 'TASK_STATUS_COPY'],
  // 项目概览从任务端共用待答订阅和只读摘要。应答及确认控件只在原会话内提供。
  // 项目交付入口与任务资源页共用实时能力状态。
  'plugin-host.ts': ['capabilityFactsOf', 'createCapabilityListWatch'],
  'views/out-of-scope-model.ts': ['inboxRequestRowsOf'],
  'views/out-of-scope-pending.tsx': ['useTaskInbox'],
  'data/api.ts': ['RemoteCallError', 'isRejection'],
  'data/directory-picker-api.ts': [],
  'data/store.ts': ['createStore'],
  'random-id.ts': ['randomId'],
  'surface-state.ts': ['projectFocus'],
  'views/dispatch-row.tsx': ['MARKDOWN_LABELS'],
  'views/runtime/runtime-model.ts': ['homeShortOf'],
  'views/split-surface-style.ts': ['SPLIT', 'splitListRules'],
  'views/workbench-icon.tsx': ['WorkbenchIcon'],
  'views/styles.ts': ['T', 'activeTabColor'],
  'views/wide-modal.tsx': ['WIDE_MODAL', 'WideModalStyle'],
}

const STYLESHEETS = `${PROJECT_CSS}\n${PROJECT_NEW_CSS}`
const usage = new Map<string, Set<string>>()
for (const [file, src] of views) classUsageOf(file, src, usage)
/**
 * 一个类能不能直接命中控件：
 * - `self`：样式表里有以它为主体的选择器，且视图里**只**用在原生控件上（用在 div / section 上的是容器类，如 `.sp-main`）；
 * - `descendant`：样式表里有「它 + 控件标签」的选择器（`.fm-field input`）。
 */
const kindsOf = (cls: string): { readonly self: boolean; readonly descendant: boolean } => {
  const k = controlClassKinds(STYLESHEETS, cls)
  const tags = [...(usage.get(cls) ?? [])]
  return { self: k.self && tags.length > 0 && tags.every(t => CONTROL_TAGS.has(t)), descendant: k.descendant }
}

test('静态扫描 1：每个原生 input / button / select / textarea 自身或最近的带类祖先带登记的基线类（指名文件与行号）', () => {
  const { bad, count } = unstyledControlsOf(views, STYLESHEETS, PROJECT_CONTROL_CLASSES, PROJECT_CONTROL_EXCEPTIONS)
  assert.ok(count > 20, `扫到的控件太少（${String(count)}），扫描可能空转`)
  assert.deepEqual(bad, [], `原生控件没有登记的基线类：\n${bad.join('\n')}`)
})

test('静态扫描 1 变异（F042-CODE-004）：组合符、标签与属性限定不相符的选择器不算命中', () => {
  const reg = new Set(['box', 'row'])
  const scan = (tsx: string, css: string): string[] => unstyledControlsOf([['m.tsx', tsx]], css, reg).bad.map(b => b.replace(/ .*$/u, ''))
  // 属性限定：`input[type="text"]` 不命中复选框
  assert.deepEqual(scan('const A = () => <div className="box"><input type="checkbox" /></div>', '.box > input[type="text"] {}'), ['m.tsx:1'])
  assert.deepEqual(scan('const A = () => <div className="box"><input type="text" /></div>', '.box > input[type="text"] {}'), [])
  // `>` 是直接子代：中间隔着 label 不命中；补上 label 这一级才命中（project-dir-picker.tsx 的「显示隐藏」复选框即此形）
  assert.deepEqual(scan('const A = () => <div className="box"><label><input type="checkbox" /></label></div>', '.box > input[type="checkbox"] {}'), ['m.tsx:1'])
  assert.deepEqual(scan('const A = () => <div className="box"><label><input type="checkbox" /></label></div>', '.box > label > input[type="checkbox"] {}'), [])
  assert.deepEqual(scan('const A = () => <div className="box"><label><input type="checkbox" /></label></div>', '.box input[type="checkbox"] {}'), [])
  // 标签不符：`.box > button` 不命中 input
  assert.deepEqual(scan('const A = () => <div className="box"><input type="text" /></div>', '.box > button {}'), ['m.tsx:1'])
  // 兄弟组合符不是祖先关系
  assert.deepEqual(scan('const A = () => <div><span className="box" /><button type="button" /></div>', '.box + button {}'), ['m.tsx:1'])
  // 自带类：主体的标签与属性也要相符
  assert.deepEqual(scan('const A = () => <input className="row" type="checkbox" />', 'input.row[type="text"] {}'), ['m.tsx:1'])
  assert.deepEqual(scan('const A = () => <button className="row" type="button" />', '.row {}'), [])
})

test('静态扫描 2：登记表里的每个类在项目样式表里都有直接命中控件的选择器；容器类不进登记表', () => {
  const missing = [...PROJECT_CONTROL_CLASSES].filter(c => { const k = kindsOf(c); return !k.self && !k.descendant })
  assert.deepEqual(missing, [], `登记了但样式表里没有直接命中控件的选择器：${missing.join('、')}`)
  // 反向自检：容器类不会被误判为可登记
  for (const container of ['sp-main', 'project-pane', 'file-tree', 'fm-card']) {
    const k = kindsOf(container)
    assert.equal(k.self || k.descendant, false, `.${container} 是容器类，判定却认为它能直接命中控件`)
  }
  for (const e of PROJECT_CONTROL_EXCEPTIONS) assert.ok(e.reason.trim().length > 4, `例外 ${e.file} ${e.anchor} 没写理由`)
})

test('静态扫描 3：项目视图里没有颜色字面量与 style 里的颜色属性', () => {
  const bad = views.flatMap(([file, src]) => colorViolationsOf(file, src))
  assert.deepEqual(bad, [], bad.join('\n'))
})

test('静态扫描 4：从 views/project/ 之外导入的本包值逐个在白名单里', () => {
  const bad: string[] = []
  const pkgClient = path.resolve(DIR, '../..')
  for (const file of sources) {
    for (const imp of outsideImportsOf(file, read(file))) {
      const target = path.relative(pkgClient, path.resolve(path.dirname(path.join(DIR, file)), imp.specifier))
      if (target.startsWith('views/project/')) continue
      if (OUTSIDE_IMPORTS[target]?.includes(imp.name) !== true) bad.push(`${file}:${String(imp.line)} 导入 ${target} 的 ${imp.name}`)
    }
  }
  assert.deepEqual(bad, [], `白名单之外的导入：\n${bad.join('\n')}`)
})
