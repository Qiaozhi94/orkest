/**
 * BUG-20261017004 —— 模型组合两级选择的纯模型：按执行器分组（组标题带额度）、组内保持 Core 次序、「（CLI 默认）」、
 * 深度子菜单「默认（= …）」+ 各档、可用性三态口径、输入框的「已有成员」组、触发键文字；两处入口共用同一组件。
 * 取代原 `mentionRowsOf`（BUG-20260929003 / 20261004007 / F033 T053）与 `comboChoicesOf` / `comboChipTextOf`（F038）的用例。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import type { ComboOption, ExecutorStatus } from '@qiaozhi/orkest-core-service/types'

import { groupHeadingOf, memberLabelOf, mentionTreeOf, pickerTreeOf, triggerTextOf } from '../src/client/views/combo-picker/combo-picker-model.ts'
import type { PickerInput } from '../src/client/views/combo-picker/combo-picker-model.ts'

const c = (executorId: string, adapter: string, model: string, effort?: string, extra: Partial<ComboOption> = {}): ComboOption => ({
  comboRef: `${executorId}//${model}/${effort ?? ''}`, comboLabel: `${adapter} · ${model}${effort === undefined ? '' : ` · ${effort}`}`, executorId, model,
  ...(effort === undefined ? {} : { effort }), ...extra,
})
const inputs = (list: readonly ComboOption[]): PickerInput[] => list.map(o => ({ id: o.comboRef, combo: o }))
const exec = (executorId: string, displayName: string, extra: Partial<ExecutorStatus> = {}): ExecutorStatus => ({ executorId, displayName, online: true, capabilities: {}, capabilityReasons: {}, ...extra })

test('按执行器分组、组与模型都保持 Core 给的次序；组内模型名不带执行器前缀与深度', () => {
  const list = [c('codex', 'Codex', 'gpt-6-sol', undefined, { cliDefault: true }), c('claude-code', 'Claude Code', 'opus'), c('codex', 'Codex', 'gpt-5.6')]
  const tree = pickerTreeOf(inputs(list), [exec('codex', 'Codex'), exec('claude-code', 'Claude Code')])
  assert.deepEqual(tree.groups.map(g => [g.executorId, g.models.map(m => m.label)]), [
    ['codex', ['gpt-6-sol（CLI 默认）', 'gpt-5.6']],
    ['claude-code', ['opus']],
  ])
})

test('组标题：额度读得到时带「· 额度 …」，读不到 / 离线 / 只有名字时只写执行器名', () => {
  const now = Date.UTC(2026, 9, 18, 8)
  assert.equal(groupHeadingOf('Codex', exec('codex', 'Codex', { rateLimits: [{ label: 'five_hour', usedPercent: 62 }] }), now), 'Codex · 额度 5H:62%')
  assert.equal(groupHeadingOf('Codex', exec('codex', 'Codex'), now), 'Codex', '没有额度读数')
  assert.equal(groupHeadingOf('Codex', exec('codex', 'Codex', { online: false, reason: '未登录' }), now), 'Codex', '离线不写额度（原因写在各行）')
  assert.equal(groupHeadingOf('Codex', { executorId: 'codex', displayName: 'Codex' }, now), 'Codex', '新建页只有名字')
  assert.equal(groupHeadingOf('Codex', undefined, now), 'Codex')
  const tree = pickerTreeOf(inputs([c('codex', 'Codex', 'm')]), [])
  assert.equal(tree.groups[0]!.heading, 'Codex', '执行器清单读不到时取组合名第一段')
})

test('深度子菜单：「默认（= CLI 值）」对应无深度变体，其后各档按 CLI 次序；每项就是 Core 给的组合，界面不拼 ref', () => {
  const list = [c('codex', 'Codex', 'gpt-5.6', undefined, { defaultEffort: 'medium' }), c('codex', 'Codex', 'gpt-5.6', 'low'), c('codex', 'Codex', 'gpt-5.6', 'high'), c('codex', 'Codex', 'm2'), c('codex', 'Codex', 'm3'), c('codex', 'Codex', 'm3', 'xhigh')]
  const [g] = pickerTreeOf(inputs(list), []).groups
  const [gpt, m2, m3] = g!.models
  assert.equal(gpt!.submenu, true)
  assert.deepEqual(gpt!.leaves.map(l => [l.label, l.id]), [['默认（= medium）', 'codex//gpt-5.6/'], ['low', 'codex//gpt-5.6/low'], ['high', 'codex//gpt-5.6/high']])
  assert.deepEqual([m2!.submenu, m2!.leaves.map(l => [l.label, l.id])], [false, [['m2', 'codex//m2/']]], '没有深度可选：没有子菜单，点模型即选默认变体')
  assert.equal(m3!.leaves[0]!.label, '默认', 'CLI 没报默认深度时只写「默认」')
  const ids = new Set(list.map(o => o.comboRef))
  for (const m of g!.models) for (const l of m.leaves) assert.ok(ids.has(l.id), `${l.id} 必须是 Core 给的组合`)
})

test('可用性口径与新建页一致：不可用置灰写原因，目录未刷新 / 状态未知可选并标注；全部不可用的模型整行置灰', () => {
  const list = [
    c('a', 'A', 'x', undefined, { availability: 'unavailable', reason: '执行器离线：未登录' }), c('a', 'A', 'x', 'high', { availability: 'unavailable', reason: '执行器离线：未登录' }),
    c('b', 'B', 'y', undefined, { availability: 'unknown', catalogStale: true }),
    c('d', 'D', 'z', undefined, { availability: 'unknown' }),
    c('e', 'E', 'w'),
  ]
  const models = pickerTreeOf(inputs(list), []).groups.map(g => g.models[0]!)
  assert.deepEqual(models.map(m => [m.disabled, m.note ?? null, m.availability]), [
    [true, '执行器离线：未登录', 'unavailable'],
    [false, '目录未刷新', 'unknown'],
    [false, '状态未知', 'unknown'],
    [false, null, 'available'],
  ])
  assert.deepEqual(models[0]!.leaves.map(l => l.disabled), [true, true])
})

test('输入框：已有成员单列一组（带执行器名），已是默认成员的组合不再列；默认变体已是成员时该模型只剩其它深度', () => {
  const combos = [c('codex', 'Codex', 'gpt'), c('codex', 'Codex', 'gpt', 'high'), c('claude-code', 'Claude Code', 'haiku')]
  const targets = [
    { key: 'p:par_d', label: 'gpt', executorId: 'codex', comboRef: 'codex//gpt/' },
    { key: 'c:codex//gpt/high', label: 'Codex · gpt · high', executorId: 'codex', comboRef: 'codex//gpt/high' },
    { key: 'c:claude-code//haiku/', label: 'Claude Code · haiku', executorId: 'claude-code', comboRef: 'claude-code//haiku/' },
  ]
  const executors = [exec('codex', 'Codex'), exec('claude-code', 'Claude Code')]
  const tree = mentionTreeOf(targets, combos, executors)
  assert.deepEqual(tree.members.map(m => [m.id, memberLabelOf(m, executors)]), [['p:par_d', 'Codex · gpt']])
  assert.deepEqual(tree.groups.map(g => g.models.map(m => [m.key, m.submenu, m.leaves.map(l => l.id)])), [
    [['m:codex//gpt', true, ['c:codex//gpt/high']]],
    [['m:claude-code//haiku', false, ['c:claude-code//haiku/']]],
  ], '叶子 id 就是 targetsOf 给的 key')
})

test('触发键文字「模型 · 深度」：显式深度写深度、有深度可选的默认变体写「默认」、没有深度只写模型；没选写明原因', () => {
  const list = [c('codex', 'Codex', 'gpt', undefined, { cliDefault: true }), c('codex', 'Codex', 'gpt', 'high', { cliDefault: true }), c('claude-code', 'Claude Code', 'haiku')]
  const tree = pickerTreeOf(inputs(list), [])
  assert.equal(triggerTextOf(tree, 'codex//gpt/high', true), 'gpt · high')
  assert.equal(triggerTextOf(tree, 'codex//gpt/', true), 'gpt · 默认')
  assert.equal(triggerTextOf(tree, 'claude-code//haiku/', true), 'haiku')
  assert.equal(triggerTextOf(tree, undefined, true), '选择模型组合')
  assert.equal(triggerTextOf(pickerTreeOf([], []), undefined, true), '没有可用的执行组合')
  assert.equal(triggerTextOf(pickerTreeOf([], []), undefined, false), '正在读取执行器…')
})

test('接线：输入框与新建页都用同一个 ComboPicker；输入框不再自绘列表，新建页不再平铺', () => {
  const read = (rel: string): string => readFileSync(new URL(`../src/client/views/${rel}`, import.meta.url), 'utf8')
  const composer = read('composer.tsx')
  assert.ok(composer.includes('<MentionPicker') && !composer.includes('role="listbox"'), '输入框经 MentionPicker')
  assert.ok(read('combo-picker/mention-picker.tsx').includes('<ComboPicker'))
  const card = read('new-entry/new-entry-card.tsx')
  assert.ok(card.includes('<ComboPicker') && card.includes('attr="data-new-entry-combo-menu"'), '新建页经 ComboPicker')
})

test('BUG-20261206003：组合带 modelLabel 时模型行用它（dsh 成员前面带 provider 显示名）；没带照旧从组合名推', () => {
  const tree = pickerTreeOf(inputs([
    c('claude-code', 'Claude Code', 'opus[1m]', undefined, { modelLabel: 'Opus 5.5', cliDefault: true }),
    c('dsh-native', 'dsh', 'opencode-go/ds', undefined, { modelLabel: 'DeepSeek V4.1 Flash', providerLabel: 'OpenCode Go' }),
    c('codex', 'Codex', 'gpt-x'),
  ]), [])
  assert.deepEqual(tree.groups.map(g => g.models.map(m => m.label)), [['Opus 5.5（CLI 默认）'], ['OpenCode Go · DeepSeek V4.1 Flash'], ['gpt-x']])
})
