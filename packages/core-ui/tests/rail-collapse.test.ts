/**
 * F033 T023 / FR-007 / UX-002 / AC-007 —— 竖栏纯模型：条目顺序与两类置灰文案、插件区派生（排除自身、无图标兜底）、展开态收起一次。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { readFileSync } from 'node:fs'

import { collapsedColumnHiddenOf, createCollapseGuard, pluginPanelsOf, RAIL_GAP_AFTER, RAIL_ITEMS, RAIL_TRACK_WIDTH, railWidthOf, samePanels } from '../src/client/rail-model.ts'
import type { PlatformRoot } from '../src/client/rail-model.ts'

// F056 T016 (FR-001)：替换 F033 VS-05 的 8 项顺序（原无「工作台」、分隔在自动化后），改为「工作台/任务/会话/项目 | 自动化/记忆/能力 | 运行时/统计」。
test('九项顺序与 F056 FR-001 一致；分隔在能力之后', () => {
  assert.deepEqual(RAIL_ITEMS.map(i => i.label), ['工作台', '任务', '会话', '项目', '自动化', '记忆', '能力', '运行时', '统计'])
  assert.equal(RAIL_GAP_AFTER, 'library')
})

// F056 T016 (FR-001)：F058 启用前「工作台」按暂未开放呈现；其余 4 项保持暂未开放。
test('范围外 5 项「暂未开放」（含未启用的工作台）；任务 / 会话 / 项目 / 运行时可用', () => {
  assert.deepEqual(RAIL_ITEMS.filter(i => i.kind === 'future_version').map(i => i.title), ['工作台 · 暂未开放', '自动化 · 暂未开放', '记忆 · 暂未开放', '能力 · 暂未开放', '统计 · 暂未开放'])
  assert.deepEqual(RAIL_ITEMS.filter(i => i.kind === 'workbench').map(i => i.key), ['task', 'session', 'project', 'runtime'])
  assert.equal(RAIL_ITEMS.find(i => i.key === 'project')?.surface, 'projects')
  assert.equal(RAIL_ITEMS.find(i => i.key === 'runtime')?.surface, 'runtime')
})

test('插件区：main 面板 ∪ panellist 图标，排除 Orkest 工作面与保留键；无图标的面板 hasIcon=false（渲染方给兜底按钮）', () => {
  const main = [{ options: { key: 'orkest-workbench' } }, { options: { key: 'conversation' } }, { options: { key: 'plugins' } }, { options: { key: 'naked', label: '裸面板' } }]
  const icons = [{ options: { id: 'plugins', order: 10, label: '插件' } }, { options: { id: 'orkest-workbench', order: 0 } }]
  const panels = pluginPanelsOf(main, icons, l => (typeof l === 'string' ? l : undefined))
  assert.deepEqual(panels, [
    { id: 'plugins', label: '插件', order: 10, hasIcon: true },
    { id: 'naked', label: '裸面板', order: Number.MAX_SAFE_INTEGER, hasIcon: false },
  ])
  assert.equal(samePanels(panels, pluginPanelsOf(main, icons, l => (typeof l === 'string' ? l : undefined))), true)
  assert.deepEqual(pluginPanelsOf([{ options: { key: 'orkest-workbench' } }], [], () => undefined), [], '只有自身时插件区为空（不出标题）')
})

test('展开态收起一次：首次展开收一次；仍展开不重复；回到收起后再展开再收一次', () => {
  const g = createCollapseGuard()
  assert.deepEqual([g.observe(false), g.observe(false), g.observe(true), g.observe(true), g.observe(false), g.observe(false)], [true, false, false, false, true, false])
  assert.equal(createCollapseGuard().observe(true), false, '本来就收起则什么都不做')
})

test('F052 FR-007（#22）：抽屉模式（< 768px）不收起——展开的抽屉不调 toggleSidebar；离开抽屉后宽屏展开态照旧收一次', () => {
  const g = createCollapseGuard()
  assert.deepEqual([g.observe(true, true), g.observe(false, true), g.observe(false, true)], [false, false, false], '抽屉打开后保持打开（收起即不可见）')
  assert.deepEqual([g.observe(false, false), g.observe(false, false)], [true, false], '回到 ≥ 768 的展开态：收一次、不反复')
  const h = createCollapseGuard()
  assert.deepEqual([h.observe(false), h.observe(false, true), h.observe(false)], [true, false, true], '抽屉期间清掉记号：之后再展开再收一次')
})

test('F052-CODE-010：收起态整列隐藏的情形（抽屉 / macOS 桌面端 / Windows 自绘标题栏）照上游 collapsedWidth 判定；守卫在这些情形下不收起——打开按钮点开后不再被收回（不只闪一下）', () => {
  const root = (platform?: string, windowsTitlebar = false): PlatformRoot => ({ dataset: platform === undefined ? {} : { platform }, hasAttribute: name => windowsTitlebar && name === 'data-windows-titlebar' })
  assert.equal(collapsedColumnHiddenOf(true, root()), true, '抽屉')
  assert.equal(collapsedColumnHiddenOf(false, root('darwin')), true, 'macOS 桌面端宽屏：收起即整列宽 0，shell.leading 挂出打开按钮')
  assert.equal(collapsedColumnHiddenOf(false, root(undefined, true)), true, 'Windows 自绘标题栏')
  assert.equal(collapsedColumnHiddenOf(false, root('linux')), false, '浏览器宽屏：收起后仍是 56px 轨道')
  assert.equal(collapsedColumnHiddenOf(false, undefined), false, '没有 DOM')
  // macOS 宽屏：收起（看不见）→ 点打开按钮展开 → 守卫不收回；离开该情形后宽屏展开态照旧收一次。
  const g = createCollapseGuard()
  const darwin = collapsedColumnHiddenOf(false, root('darwin'))
  assert.deepEqual([g.observe(true, darwin), g.observe(false, darwin), g.observe(false, darwin)], [false, false, false])
  assert.deepEqual([g.observe(false, false), g.observe(false, false)], [true, false])
})

test('F052-CODE-012：nav 宽度——平常 56px 轨道；收起态整列隐藏时铺满整列（抽屉列宽 min(260, 视口 - 48)，免得右侧约 200px 空白）', () => {
  assert.equal(railWidthOf(false), RAIL_TRACK_WIDTH)
  assert.equal(RAIL_TRACK_WIDTH, 56)
  assert.equal(railWidthOf(true), '100%')
})

test('F052-CODE-011（#22）：两处接线有结构断言——竖栏把 drawer 经 collapsedColumnHiddenOf 交给守卫与 nav 宽度；插件入口把 RailOpener 交给 installOrkestUi（去掉任一即红）', () => {
  const strip = (t: string): string => t.replace(/\/\*[\s\S]*?\*\//gu, '').replace(/(^|[^:'"`\\])\/\/.*$/gmu, '$1')
  const src = (f: string): string => strip(readFileSync(new URL(`../src/client/${f}`, import.meta.url), 'utf8'))
  const rail = src('rail.tsx')
  assert.match(rail, /export function Rail\(\{[^}]*\bdrawer\b[^}]*\}: RailProps\)/u, 'Rail 从 sidebar 的 props 取 drawer')
  assert.match(rail, /const hiddenWhenCollapsed = collapsedColumnHiddenOf\(drawer === true, globalThis\.document\?\.documentElement\)/u)
  assert.match(rail, /guard\.current\.observe\(collapsed, hiddenWhenCollapsed\)/u, '守卫收到豁免判定')
  assert.match(rail, /width: railWidthOf\(hiddenWhenCollapsed\)/u, 'nav 宽度按同一判定')
  assert.match(rail, /function OrkestRail\(props: RailProps\) \{ return <Rail \{\.\.\.props\}/u, 'railWith 原样转发 props（含 drawer）')
  const index = src('index.ts')
  assert.match(index, /installOrkestUi\([^\n]*\{[^\n}]*\bRailOpener\b[^\n}]*\}\)/u, 'index.ts 把 RailOpener 交给 installOrkestUi（去掉 = 不占 shell.leading）')
  assert.match(index, /import \{ RailOpener \} from '\.\/rail-opener\.tsx'/u)
})
