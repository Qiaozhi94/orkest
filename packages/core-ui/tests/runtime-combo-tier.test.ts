/**
 * F014 T023（spec FR-013 / AC-010）：档次与来源、未标、依据；可覆盖判定。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'

import ts from 'typescript'

import type { RuntimeExecutorView } from '@qiaozhi/orkest-core-service/types'

import { COMBO_TIER_OPTIONS, comboRowsOfExecutor } from '../src/client/views/runtime/runtime-model.ts'

const exec: RuntimeExecutorView = {
  executorId: 'x', displayName: 'X', online: true, capabilities: {}, capabilityReasons: {}, protocolFamily: 'acp', observedAt: 1, capabilityTable: [], inflight: [],
  combos: [
    { comboRef: 'a', label: 'A', availability: 'available', rateLimits: false, tier: { value: 'economy', source: 'auto', basis: '协调调用 c1' } },
    { comboRef: 'b', label: 'B', availability: 'available', rateLimits: false, tier: { value: 'strong', source: 'user', basis: '用户指定' } },
    { comboRef: 'c', label: 'C', availability: 'available', rateLimits: false, tier: { value: 'standard', source: 'import', basis: '档次表' } },
    { comboRef: 'd', label: 'D', availability: 'available', rateLimits: false, windows: [{ label: '5h', usedPercent: 100 }] },
  ],
}

test('档次文本：自动 / 你改 / 导入 / 未标；悬停依据；可覆盖', () => {
  const rows = comboRowsOfExecutor(exec)
  assert.deepEqual(rows.map(r => r.tierText), ['economy（自动）', 'strong（你改）', 'standard（导入）', '未评级'])
  assert.equal(rows[0]?.tierBasis, '协调调用 c1')
  assert.match(rows[3]?.tierBasis ?? '', /未评级仍可派工/u)
  assert.ok(rows.every(r => r.overridable))
})

test('组合行额度用该组合的窗口（含观测窗口叠加）', () => {
  assert.equal(comboRowsOfExecutor(exec)[3]?.quota?.text, '5H:100%')
})

test('下拉选项 = 三档，与协调者词表一致', () => {
  assert.deepEqual(COMBO_TIER_OPTIONS, ['strong', 'standard', 'economy'])
})

// ---------------------------------------------------------------- F048 T901 [TEST]（`AC-005`、`AC-003`；`FR-003`、`FR-005`、§3 范围外）
// 验收轨，只依据 spec FR-003 / FR-005 / §3（dsh 原生页不分组）与 design §1 / §6（`ComboTable` 的 `grouped` 开关、模型行
// `data-runtime-combo-group`），不读实现轨的产品改动。core-ui 单测里没有 React（宿主外部依赖），这里按视图源码的 TSX 语法树断言；
// 浏览器里「模型行没有档次菜单」「深度行改档次」在 `e2e/runtime-surface-dense.spec.ts`（T904）。
// 红灯期（2026-11-24）新用例挂 `todo`；转绿时由实现轨把 `F048_TODO` 改成 `{}`，断言不改。

const F048_TODO = {}
const RUNTIME_DIR = new URL('../src/client/views/runtime/', import.meta.url)
const sourceOf = (name: string): ts.SourceFile => ts.createSourceFile(name, readFileSync(new URL(name, RUNTIME_DIR), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)

type JsxTag = ts.JsxOpeningElement | ts.JsxSelfClosingElement
function jsxTags(node: ts.Node): JsxTag[] {
  const out: JsxTag[] = []
  const walk = (n: ts.Node): void => { if (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) out.push(n); ts.forEachChild(n, walk) }
  walk(node)
  return out
}
const tagName = (t: JsxTag): string => t.tagName.getText()
const attrOf = (t: JsxTag, name: string): ts.JsxAttribute | undefined =>
  t.attributes.properties.find((p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText() === name)
/** `grouped` / `grouped={true}` 算开；不写或 `grouped={false}` 算不开。 */
const groupedOn = (t: JsxTag): boolean => {
  const a = attrOf(t, 'grouped')
  if (a === undefined) return false
  return a.initializer === undefined || (ts.isJsxExpression(a.initializer) && a.initializer.expression?.kind === ts.SyntaxKind.TrueKeyword)
}
const comboTablesIn = (name: string): JsxTag[] => jsxTags(sourceOf(name)).filter(t => tagName(t) === 'ComboTable')

test('F048 FR-003 / §3：概览与 CLI 类 adapter 页的组合表开 grouped；dsh 原生页（两态）不开', F048_TODO, () => {
  const native = comboTablesIn('native-page.tsx')
  assert.ok(native.length >= 2, '前提：dsh 原生页可用 / 不可用两态各一张组合表')
  for (const u of native) assert.equal(groupedOn(u), false, 'dsh 原生页不分组（路由本就各自单行）')
  const decl = sourceOf('combo-table.tsx').statements.find((s): s is ts.FunctionDeclaration => ts.isFunctionDeclaration(s) && s.name?.text === 'ComboTable')
  assert.ok(decl !== undefined, '前提：combo-table.tsx 有 ComboTable')
  assert.equal(/\bgrouped\b/u.test(decl.parameters.map(p => p.getText()).join(',')), true, 'ComboTable 尚未有 grouped 开关（design §1）')
  for (const page of ['overview.tsx', 'adapter-page.tsx']) {
    const uses = comboTablesIn(page)
    assert.ok(uses.length >= 1, `${page} 用了组合表`)
    for (const u of uses) assert.equal(groupedOn(u), true, `${page}：<ComboTable … grouped>`)
  }
})

test('F048 FR-005：模型行（data-runtime-combo-group）不提供档次菜单——其下没有 TierCell / Menu / data-combo-tier-menu', F048_TODO, () => {
  const files = readdirSync(RUNTIME_DIR).filter(f => f.endsWith('.tsx'))
  const groupRows = files.flatMap(f => jsxTags(sourceOf(f)).filter(t => attrOf(t, 'data-runtime-combo-group') !== undefined).map(t => [f, t] as const))
  assert.ok(groupRows.length >= 1, '运行时面尚未渲染模型行（data-runtime-combo-group，design §6）')
  for (const [file, open] of groupRows) {
    const element = ts.isJsxOpeningElement(open) ? open.parent : open
    const inner = jsxTags(element).filter(t => t !== open)
    const bad = inner.filter(t => ['TierCell', 'Menu'].includes(tagName(t)) || attrOf(t, 'data-combo-tier-menu') !== undefined)
    assert.deepEqual(bad.map(t => tagName(t)), [], `${file}：模型行里不放档次菜单（改档次在展开后的深度行上）`)
  }
})
