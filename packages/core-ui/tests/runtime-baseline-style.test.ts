/**
 * BUG-20261109003 —— 运行时面照基线稿（`ui-reference/orkest-baseline/` 运行时面 VS-27–VS-29）：结构与样式不自造。
 * 断言落在两处：纯模型（说明格不写填充文字、24 小时制时刻、快照位置缩写 ~/）与视图源码结构（基线的类名与列、无原生下拉）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'

import type { RuntimeCapability } from '@qiaozhi/orkest-core-service/types'
import { CAPABILITY_IDS } from '@qiaozhi/orkest-contracts'

import { capabilityRowsOf, clockOf, observedAtTextOf, snapshotLineOf } from '../src/client/views/runtime/runtime-model.ts'
import { RUNTIME_CSS } from '../src/client/views/runtime/runtime-style.ts'

const dir = new URL('../src/client/views/runtime/', import.meta.url)
const read = (name: string): string => readFileSync(new URL(name, dir), 'utf8')
const views = readdirSync(dir).filter(f => f.endsWith('.tsx')).map(f => [f, read(f)] as const)

test('样式表照搬基线的 .rt-* / .sp-* 规则：胶囊 tab、卡片、左栏选中行；只用 dsh 语义 token', () => {
  assert.match(RUNTIME_CSS, /\.rt-tabs button \{[^}]*border-radius: 999px/, 'tab 是胶囊（基线 app.css .rt-tabs button）')
  assert.match(RUNTIME_CSS, /\.rt-tabs button\.active \{[^}]*--dsw-specific-sidebar-nav-item-active-accent/, '选中 tab 填底')
  assert.match(RUNTIME_CSS, /\.rt-card \{[^}]*border-radius: 12px/, 'adapter 页在卡片里')
  assert.match(RUNTIME_CSS, /\.sp-item\.active \{[^}]*border-left-color/, '左栏选中行左侧强调边')
  assert.match(RUNTIME_CSS, /\.rt-body \{[^}]*overflow-y: auto/, '只有正文区滚动')
  assert.doesNotMatch(RUNTIME_CSS, /#[0-9a-f]{3,6}\b|rgb\(/i, '不写色值')
})

test('视图结构：tab 用基线类名、没有浏览器原生下拉、能力位表没有「来源」列', () => {
  const surface = read('runtime-surface.tsx')
  assert.match(surface, /className="rt-tabs"/)
  assert.doesNotMatch(surface, /borderBottom: `2px solid/, '不是下划线 tab')
  for (const [name, src] of views) assert.doesNotMatch(src, /<select\b/, `${name} 不用原生 <select>`)
  const caps = read('capability-table.tsx')
  assert.doesNotMatch(caps, /'来源'/, '能力位表三列：能力 / 取值 / 说明')
  assert.match(read('adapter-page.tsx'), /className="rt-card"/)
  assert.doesNotMatch(surface, /添加机器 · \{LATER\}<\/button>|>暂停全部派工 · \{LATER\}</, '「后续版本开放」只在 title 里')
})

test('能力位说明：✓ 不写「探测成立」「保留声明值」之类的填充；✗ 必带原因；? 写事实', () => {
  const table: RuntimeCapability[] = CAPABILITY_IDS.map(id => ({ id, value: true, source: 'probed', reason: '探测成立' }))
  const patch = (id: string, c: Partial<RuntimeCapability>): void => { const i = table.findIndex(x => x.id === id); table[i] = { ...table[i]!, ...c } }
  patch('resume', { source: 'declared', reason: '尚未探测：保留声明值' })
  patch('stop', { value: false, reason: '探测不成立' })
  patch('steer_followup', { value: 'unknown', source: 'unknown', reason: '' })
  patch('per_turn_model', { reason: '每个会话可以选自己的协调载体' })
  const of = (id: string) => capabilityRowsOf(table).find(r => r.id === id)!
  assert.equal(of('stream_events').reason, '')
  assert.equal(of('resume').reason, '')
  assert.equal(of('per_turn_model').reason, '每个会话可以选自己的协调载体', '真原因照写')
  assert.equal(of('stop').reason, '探测不成立')
  assert.equal(of('steer_followup').reason, '尚未探测 · 这台机器上还没跑过')
  assert.equal(of('approvals').active?.reason, '')
  assert.equal(of('resume').source, '声明', '来源仍在（悬停呈现）')
})

test('时刻一律 24 小时制：当天「今天 HH:MM」、跨天「M/D HH:MM」；时钟 HH:MM:SS', () => {
  const now = new Date(2026, 10, 9, 21, 0, 0).getTime()
  assert.equal(observedAtTextOf(new Date(2026, 10, 9, 20, 1, 13).getTime(), now), '今天 20:01')
  assert.equal(observedAtTextOf(new Date(2026, 10, 8, 9, 5).getTime(), now), '11/8 09:05')
  assert.equal(clockOf(new Date(2026, 10, 9, 8, 1, 13).getTime()), '08:01:13')
  assert.equal(clockOf(undefined), '—')
})

test('快照位置：家目录缩写成 ~/（基线 VS-27）；别处照写', () => {
  assert.equal(snapshotLineOf({ root: '/home/tester/.dsh/orkest/workspace-snapshots', bytes: 1024 }), '工作区快照占用 1.0 KB · 位置 ~/.dsh/orkest/workspace-snapshots')
  assert.equal(snapshotLineOf({ root: '/Users/a/x' }), '工作区快照占用 读不出 · 位置 ~/x')
  assert.equal(snapshotLineOf({ root: '/srv/data' }), '工作区快照占用 读不出 · 位置 /srv/data')
})

// ---------------------------------------------------------------- F048 T901 [TEST]（`AC-001`、`AC-005`；`FR-001`、`FR-005`）
// 验收轨，只依据 spec FR-001 / FR-005 与 design §6 写明的样式规则（单行、原因行省略、档次「▾」可见性），不读实现轨的产品改动。
// 浏览器里的逐元素单行判定在 `e2e/runtime-surface-dense.spec.ts`（T904）；这里只守规则本身在样式表里。
// 红灯期（2026-11-24）新用例挂 `todo`；转绿时由实现轨把 `F048_TODO` 改成 `{}`，断言不改。

const F048_TODO = {}

interface CssRule { readonly media?: string; readonly selectors: readonly string[]; readonly decls: ReadonlyMap<string, string> }

/** 最小 CSS 解析：顶层规则与一层 `@media` 块；选择器按逗号拆开并规整空白与 `>`。 */
function parseCss(css: string, media?: string): CssRule[] {
  const out: CssRule[] = []
  let i = 0
  while (i < css.length) {
    const open = css.indexOf('{', i)
    if (open < 0) break
    const prelude = css.slice(i, open).trim()
    let depth = 1
    let j = open + 1
    while (j < css.length && depth > 0) { if (css[j] === '{') depth += 1; else if (css[j] === '}') depth -= 1; j += 1 }
    const body = css.slice(open + 1, j - 1)
    if (prelude.startsWith('@media')) out.push(...parseCss(body, prelude.replace(/^@media\s*/u, '').replace(/\s+/gu, ' ')))
    else {
      const decls = new Map<string, string>()
      for (const d of body.split(';')) { const k = d.indexOf(':'); if (k > 0) decls.set(d.slice(0, k).trim(), d.slice(k + 1).trim()) }
      out.push({ ...(media === undefined ? {} : { media }), selectors: prelude.split(',').map(s => s.trim().replace(/\s+/gu, ' ').replace(/\s*>\s*/gu, ' > ')), decls })
    }
    i = j
  }
  return out
}

const CSS_RULES = parseCss(RUNTIME_CSS)
const has = (r: CssRule, decls: Readonly<Record<string, string>>): boolean => Object.entries(decls).every(([k, v]) => r.decls.get(k) === v)
const ruleFor = (selector: RegExp, decls: Readonly<Record<string, string>>, media?: RegExp): CssRule | undefined =>
  CSS_RULES.find(r => (media === undefined ? r.media === undefined : media.test(r.media ?? '')) && has(r, decls) && r.selectors.some(s => selector.test(s)))

test('前提：样式解析器认得出现有规则（.rt-table th 的字号、.rt-tier > i 的颜色）', () => {
  assert.ok(ruleFor(/\.rt-table th$/u, { 'font-size': '12px' }) !== undefined)
  assert.ok(ruleFor(/\.rt-tier > i$/u, { 'font-size': '11px' }) !== undefined)
  const m = parseCss(`@media (hover: none) { ${'[data-runtime-surface]'} .rt-tier>i { visibility: visible; } } a, b > c { x: 1 }`)
  assert.deepEqual(m.map(r => [r.media, r.selectors, Object.fromEntries(r.decls)]), [['(hover: none)', ['[data-runtime-surface] .rt-tier > i'], { visibility: 'visible' }], [undefined, ['a', 'b > c'], { x: '1' }]])
})

test('F048 FR-001：表头不折行；额度段内不折行（段之间仍可换行）', F048_TODO, () => {
  assert.ok(ruleFor(/\.rt-table th$/u, { 'white-space': 'nowrap' }) !== undefined, '表头 th：white-space: nowrap（design §6）')
  assert.ok(ruleFor(/\.q-seg$/u, { 'white-space': 'nowrap' }) !== undefined, '额度段 .q-seg：white-space: nowrap（design §6）')
  assert.ok(ruleFor(/\.dd-quota$/u, { 'flex-wrap': 'wrap' }) !== undefined, '.dd-quota 仍是 flex-wrap，段之间可换行')
  assert.ok(!CSS_RULES.some(r => r.media === undefined && r.decls.get('white-space') === 'nowrap' && r.selectors.some(s => s.endsWith('.rt-table td'))), '不是整列 td 一律不折行（原因行与额度段可折）')
})

test('F048 FR-001 / FR-002：离线原因行与状态未知文字单行省略——display:block、max-width:28em、overflow:hidden、text-overflow:ellipsis、nowrap', F048_TODO, () => {
  const clip = { 'max-width': '28em', overflow: 'hidden', 'text-overflow': 'ellipsis', 'white-space': 'nowrap' }
  assert.ok(CSS_RULES.some(r => r.media === undefined && has(r, { display: 'block', ...clip })), `原因行（design §6）的省略规则：${CSS_RULES.filter(r => r.decls.get('text-overflow') !== undefined).map(r => r.selectors.join(', ')).join(' | ') || '无'}`)
})

test('推荐档次只在折叠区出现，具体组合的编辑箭头始终可见', () => {
  assert.match(read('overview.tsx'), /<details[^>]*data-runtime-ratings/u)
  assert.match(read('adapter-page.tsx'), /<details[^>]*data-runtime-ratings/u)
  assert.ok(ruleFor(/\.rt-tier > i$/u, { 'font-style': 'normal' }) !== undefined)
  assert.ok(!CSS_RULES.some(r => r.selectors.some(sel => /\.rt-tier\b.* > i$/u.test(sel)) && (r.decls.get('visibility') === 'hidden' || r.decls.get('display') === 'none')))
})
