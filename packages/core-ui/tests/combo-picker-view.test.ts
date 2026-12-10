/**
 * BUG-20261020002 —— 组合菜单的可见部分：不过滤每组最多 3 项（CLI 默认 → 已选 → 最近 → 目录次序），其余折成「更多（N）…」；
 * 过滤（模型名 / 执行器名，不区分大小写）每组最多 8、全菜单最多 12 个模型行，超出写「还有 K 项」；「更多」限定到该执行器。
 * 行数始终有上限——dsh Menu 带子菜单时不滚动，53 个模型的组不能整组画出来。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { ComboOption } from '@qiaozhi/orkest-core-service/types'

import { pickerTreeOf } from '../src/client/views/combo-picker/combo-picker-model.ts'
import { DEFAULT_PER_GROUP, FILTER_PER_GROUP, FILTER_TOTAL, visibleTreeOf } from '../src/client/views/combo-picker/combo-picker-view.ts'

const combo = (executorId: string, model: string, extra: Partial<ComboOption> = {}): ComboOption => ({ comboRef: `c:${executorId}/${model}`, comboLabel: `${executorId} · ${model}`, executorId, model, ...extra })
const many = Array.from({ length: 53 }, (_, i) => combo('opencode', `oc-model-${String(i).padStart(2, '0')}`, i === 5 ? { cliDefault: true } : {}))
const tree = pickerTreeOf([combo('codex', 'gpt-a'), combo('codex', 'gpt-b'), ...many].map(c => ({ id: c.comboRef, combo: c })), [{ executorId: 'codex', displayName: 'Codex' }, { executorId: 'opencode', displayName: 'OpenCode' }])
const labels = (v: ReturnType<typeof visibleTreeOf>, executorId: string) => v.groups.find(g => g.group.executorId === executorId)?.models.map(m => m.label.replace(/（CLI 默认）$/u, ''))
const keyOf = (model: string) => `m:opencode//${model}`

test('不过滤：每组最多 3 项，CLI 默认排第一、其余按目录次序；超出的折成「更多（N）」', () => {
  const v = visibleTreeOf(tree, { text: '' }, [], [])
  assert.deepEqual(labels(v, 'opencode'), ['oc-model-05', 'oc-model-00', 'oc-model-01'])
  const oc = v.groups.find(g => g.group.executorId === 'opencode')!
  assert.deepEqual([oc.hidden, oc.hiddenAs], [53 - DEFAULT_PER_GROUP, 'more'])
  assert.deepEqual([labels(v, 'codex'), v.groups[0]!.hidden], [['gpt-a', 'gpt-b'], 0])
})

test('不过滤：已选的模型排在 CLI 默认之后、最近选过的按最近次序，不在前 3 的模型也能露出来', () => {
  const v = visibleTreeOf(tree, { text: '' }, ['c:opencode/oc-model-50'], [keyOf('oc-model-40'), keyOf('oc-model-30')])
  assert.deepEqual(labels(v, 'opencode')?.sort(), ['oc-model-05', 'oc-model-40', 'oc-model-50'].sort())
  const recentOnly = visibleTreeOf(tree, { text: '' }, [], [keyOf('oc-model-40'), keyOf('oc-model-30')])
  assert.deepEqual(labels(recentOnly, 'opencode')?.sort(), ['oc-model-05', 'oc-model-30', 'oc-model-40'].sort())
})

test('过滤：模型名不区分大小写的子串；每组最多 8 项，超出写「还有 K 项」；没有匹配即 empty', () => {
  const v = visibleTreeOf(tree, { text: 'OC-MODEL-1' }, [], [])
  const oc = v.groups.find(g => g.group.executorId === 'opencode')!
  assert.equal(oc.models.length, FILTER_PER_GROUP)
  assert.deepEqual([oc.hidden, oc.hiddenAs], [10 - FILTER_PER_GROUP, 'narrow'])
  assert.equal(v.groups.some(g => g.group.executorId === 'codex'), false)
  assert.equal(visibleTreeOf(tree, { text: 'oc-model-52' }, [], []).groups[0]?.models[0]?.label, 'oc-model-52', '最后一个模型也能过滤出来')
  assert.equal(visibleTreeOf(tree, { text: 'nothing-like-this' }, [], []).empty, true)
})

test('过滤：执行器名命中即列该组（仍受每组上限）；全菜单模型行不超过 12', () => {
  const v = visibleTreeOf(tree, { text: 'open' }, [], [])
  assert.equal(v.groups.length, 1)
  const total = visibleTreeOf(tree, { text: 'o' }, [], []).groups.reduce((n, g) => n + g.models.length, 0)
  assert.ok(total <= FILTER_TOTAL, `模型行 ${String(total)}`)
})

test('限定执行器（点「更多」）：只列该组，空过滤也按每组上限，再输入在组内过滤', () => {
  const scoped = visibleTreeOf(tree, { text: '', scope: 'opencode' }, [], [])
  assert.deepEqual(scoped.groups.map(g => [g.group.executorId, g.models.length, g.hiddenAs]), [['opencode', FILTER_PER_GROUP, 'narrow']])
  assert.deepEqual(scoped.members, [])
  assert.deepEqual(labels(visibleTreeOf(tree, { text: '52', scope: 'opencode' }, [], []), 'opencode'), ['oc-model-52'])
  assert.equal(visibleTreeOf(tree, { text: 'gpt', scope: 'opencode' }, [], []).empty, true)
})
