/**
 * F048 T903 [TEST]（`AC-003`、`AC-004`、`AC-006`；兼测 `FR-003`、`FR-004`、`NFR-002`）—— 执行组合按「执行器 + 模型」分组的纯模型 `comboGroupsOf`。
 * 验收轨，只依据 spec FR-003 / FR-004 / NFR-002 与 design §2（`ComboGroup` 接口、分组键、组标签、组额度、组状态胶囊）、§7、§9，
 * 不读实现轨的产品改动。
 *
 * 被测接口（实现轨照此实现）：
 * - `packages/core-ui/src/client/views/runtime/combo-groups.ts` 导出 `comboGroupsOf(rows)`，由 `runtime-model.ts` 再导出（同一函数）；
 * - `@qiaozhi/orkest-contracts` 导出 `COMBO_LABEL_SEPARATOR`（值 `' · '`，只加导出、不改值）。
 *
 * 夹具：组合行一律经现有的 `comboRowsOfExecutor` / `comboRowsOf` 从 `RuntimeExecutorView` 产生（生产输入就是它们），
 * 标识用 contracts 的 `comboRefOf`、显示名用 `comboLabelOf` 生成——Core 改了标签拼法即红（design §9 残余风险）。
 *
 * 说明（交给实现轨与检视）：
 * - 「深度标签超过 6 个时只列前 5 个 + 「+<n>」」是视图细节（design §6），`ComboGroup` 只给全量 `efforts`；本文件断言全量与顺序，
 *   截断由基线稿 browser-check（T002）与检视守着。
 * - 「折叠组渲染出的深度行数为 0」需要渲染：core-ui 单测里没有 React（宿主外部依赖），这一半在 `e2e/runtime-surface-dense.spec.ts`
 *   （T904，折叠时 `[data-runtime-combo-row^="e2e-limited/"]` 为 0）；本文件只守「分组对每个组合只访问一次」。
 *
 * 红灯期（2026-11-24）新用例挂 `todo`；转绿时由实现轨把 `TODO` 改成 `{}`，断言不改。
 */
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'

import * as contracts from '@qiaozhi/orkest-contracts'
import { CLI_DEFAULT_MODEL, comboLabelOf, comboRefOf } from '@qiaozhi/orkest-contracts'
import type { RuntimeCombo, RuntimeExecutorView, RuntimeView } from '@qiaozhi/orkest-core-service/types'

import type { QuotaView } from '../src/client/copy.ts'
import { comboRowsOf, comboRowsOfExecutor } from '../src/client/views/runtime/runtime-model.ts'
import type { ComboRow } from '../src/client/views/runtime/runtime-model.ts'

const TODO = {}

interface ComboGroup {
  readonly key: string
  readonly label: string
  readonly rows: readonly ComboRow[]
  readonly efforts: readonly string[]
  readonly dispatchable: number
  readonly tierText: string
  readonly tierTitle?: string
  readonly quota?: QuotaView | { readonly mixed: true; readonly exhausted: boolean; readonly title: string }
  readonly tag?: { readonly kind: 'coordinator' | 'blocked' | 'some-blocked'; readonly text: string; readonly title?: string }
}
type GroupsOf = (rows: readonly ComboRow[]) => readonly ComboGroup[]

/** 动态加载尚未提供的模块：缺模块 / 缺导出时失败在这一句上（不让整个文件加载失败）。 */
async function load(): Promise<GroupsOf> {
  let mod: Record<string, unknown>
  try { mod = await import(new URL('../src/client/views/runtime/combo-groups.ts', import.meta.url).href) as Record<string, unknown> }
  catch (e) { return assert.fail(`combo-groups.ts 尚未提供（T004）：${e instanceof Error ? e.message.split('\n')[0] ?? '' : String(e)}`) }
  assert.equal(typeof mod.comboGroupsOf, 'function', 'combo-groups.ts 尚未导出 comboGroupsOf（T004）')
  return mod.comboGroupsOf as GroupsOf
}

const NOW = new Date(2026, 10, 24, 9, 0, 0).getTime()
const HOUR = 3_600_000

interface ComboSpec { readonly model: string; readonly effort?: string; readonly configId?: string; readonly extra?: Partial<RuntimeCombo> }

/** 组合事实：ref 经 `comboRefOf`、显示名经 `comboLabelOf`（与 Core 同一实现）。 */
function combo(executorId: string, adapter: string, s: ComboSpec, display: { readonly cliDefaultModel?: string } = {}): RuntimeCombo {
  const input = { executorId, model: s.model, ...(s.effort === undefined ? {} : { effort: s.effort }), ...(s.configId === undefined ? {} : { configId: s.configId }) }
  return {
    comboRef: comboRefOf(input), label: comboLabelOf(input, { adapter, ...display }), executorId, model: s.model, ...(s.effort === undefined ? {} : { effort: s.effort }),
    availability: 'available', rateLimits: false, ...s.extra,
  }
}

const exec = (executorId: string, combos: readonly RuntimeCombo[], extra: Partial<RuntimeExecutorView> = {}): RuntimeExecutorView => ({
  executorId, displayName: executorId, online: true, capabilities: {}, capabilityReasons: {}, protocolFamily: 'acp', observedAt: 1, capabilityTable: [], combos, inflight: [], ...extra,
})

const view = (executors: readonly RuntimeExecutorView[]): RuntimeView => ({
  machine: { hostname: 'lab', kind: 'local', state: 'online', processCount: 0, recycledCount: 0, snapshotStore: { root: '/r' } },
  native: { available: true, routes: [{ comboRef: 'dsh-native/deepseek/chat', label: 'deepseek · chat' }], unlisted: [] }, executors, probing: false, observedAt: 1,
})

const efforts7 = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const
const models7 = ['gpt-5.5', 'gpt-5.6', 'o4', 'o4-mini', 'gpt-5.5-codex', 'gpt-5.1', 'gpt-4.1'] as const
const refsOf = (rows: readonly ComboRow[]): string[] => rows.map(r => r.comboRef)

// ---------------------------------------------------------------- 契约：分隔符导出

test('contracts 导出 COMBO_LABEL_SEPARATOR（值为「 · 」），comboLabelOf 以它连接各段、深度恒为最后一段', TODO, () => {
  const sep = (contracts as unknown as Record<string, unknown>).COMBO_LABEL_SEPARATOR
  assert.equal(sep, ' · ', 'contracts 尚未导出 COMBO_LABEL_SEPARATOR（T004）')
  const label = comboLabelOf({ executorId: 'codex', model: 'gpt-5.5', effort: 'high' }, { adapter: 'Codex' })
  assert.deepEqual(label.split(sep as string), ['Codex', 'gpt-5.5', 'high'])
})

test('runtime-model.ts 再导出 comboGroupsOf（同一函数，视图只从纯模型取口径）', TODO, async () => {
  const groupsOf = await load()
  const model = await import('../src/client/views/runtime/runtime-model.ts') as unknown as Record<string, unknown>
  assert.equal(model.comboGroupsOf, groupsOf, 'runtime-model.ts 尚未再导出 comboGroupsOf（T004）')
})

// ---------------------------------------------------------------- 分组键与组标签

test('US-002：Codex 7 个模型 × 7 档深度 → 7 组、每组 7 行；组标签「Codex · <模型>」；深度按组内行序', TODO, async () => {
  const groupsOf = await load()
  const e = exec('codex', models7.flatMap(m => efforts7.map(effort => combo('codex', 'Codex', { model: m, effort }))))
  const rows = comboRowsOfExecutor(e, NOW)
  assert.equal(rows.length, 49)
  const groups = groupsOf(rows)
  assert.equal(groups.length, 7, '一行一个模型')
  assert.deepEqual(groups.map(g => g.label), models7.map(m => `Codex · ${m}`), '组标签 = 行标签去掉末尾「 · <深度>」')
  for (const g of groups) {
    assert.equal(g.rows.length, 7)
    assert.deepEqual([...g.efforts], [...efforts7], `${g.label} 的深度按组内行序`)
    assert.deepEqual([...g.efforts], g.rows.map(r => r.effort))
  }
  assert.equal(new Set(groups.map(g => g.key)).size, 7, '组键各不相同')
})

test('FR-003：只有 1 个组合的模型（含没有深度的模型）自成一组、组标签就是行标签', TODO, async () => {
  const groupsOf = await load()
  const e = exec('agy', [combo('agy', 'agy', { model: 'gpt-oss-120b' }), combo('agy', 'agy', { model: 'gemini-3-pro', effort: 'high' }), combo('agy', 'agy', { model: 'gemini-3-pro', effort: 'low' })])
  const rows = comboRowsOfExecutor(e, NOW)
  const groups = groupsOf(rows)
  assert.equal(groups.length, 2)
  const single = groups.find(g => g.rows.length === 1)
  assert.ok(single !== undefined)
  assert.equal(single.label, 'agy · gpt-oss-120b')
  assert.equal(single.label, single.rows[0]?.label, '单组合组的标签与行标签相同')
  assert.deepEqual([...single.efforts], ['默认'], '没有深度的组合行的深度是「默认」（现状），组照样带它')
  assert.equal(groups.find(g => g.rows.length === 2)?.label, 'agy · gemini-3-pro')
})

test('design §2：分组键 = 执行器 + 配置 + 模型（parseComboRef 的三段，带分隔防撞）——同模型不同配置 / 不同执行器各自成组，拼接相同的也不撞', TODO, async () => {
  const groupsOf = await load()
  const rows = [
    ...comboRowsOfExecutor(exec('codex', [
      combo('codex', 'Codex', { model: 'm', effort: 'low', configId: 'a' }), combo('codex', 'Codex', { model: 'm', effort: 'high', configId: 'a' }),
      combo('codex', 'Codex', { model: 'm', effort: 'low', configId: 'b' }),
      combo('codex', 'Codex', { model: 'xm', effort: 'low' }), combo('codex', 'Codex', { model: 'm', effort: 'low', configId: 'x' }),
    ]), NOW),
    ...comboRowsOfExecutor(exec('ab', [combo('ab', 'AB', { model: 'c', effort: 'low' })]), NOW),
    ...comboRowsOfExecutor(exec('a', [combo('a', 'A', { model: 'bc', effort: 'low' })]), NOW),
  ]
  const groups = groupsOf(rows)
  assert.deepEqual(groups.map(g => refsOf(g.rows)), [
    ['codex/a/m/low', 'codex/a/m/high'],
    ['codex/b/m/low'],
    ['codex//xm/low'],
    ['codex/x/m/low'],
    ['ab//c/low'],
    ['a//bc/low'],
  ], '配置 a / b / x 与没有配置的 xm 各自成组；ab+c 与 a+bc 不撞')
  assert.equal(new Set(groups.map(g => g.key)).size, groups.length)
})

test('design §2 / §7：parseComboRef 解析不出的 ref（非四段）自成一组、照原样单行，不丢行', TODO, async () => {
  const groupsOf = await load()
  const base = comboRowsOfExecutor(exec('x', [combo('x', 'X', { model: 'm', effort: 'low' })]), NOW)[0]
  assert.ok(base !== undefined)
  const odd: ComboRow[] = [
    { ...base, comboRef: 'weird', label: 'Weird · low' },
    { ...base, comboRef: 'dsh-native/deepseek/chat', label: 'deepseek · chat' },
    { ...base, comboRef: 'also/weird', label: 'Weird · low' },
  ]
  const groups = groupsOf(odd)
  assert.equal(groups.length, 3, '同标签的两个怪 ref 也不合并')
  assert.deepEqual(groups.map(g => refsOf(g.rows)), [['weird'], ['dsh-native/deepseek/chat'], ['also/weird']])
  assert.deepEqual(groups.map(g => g.label), ['Weird · low', 'deepseek · chat', 'Weird · low'], '组标签就是行标签')
})

test('组标签只去掉最后一段深度：dsh 原生「provider · model」、zcode「当前默认模型：<名>」照留；标签不以「 · <深度>」结尾时退化为第一行的完整标签', TODO, async () => {
  const groupsOf = await load()
  const native = comboRowsOfExecutor(exec('dsh-native', ['high', 'low'].map(effort => combo('dsh-native', 'dsh', { model: 'deepseek/chat', effort }))), NOW)
  assert.equal(native[0]?.label, 'dsh · deepseek · chat · high', '前提：dsh 原生的模型段含「 · 」')
  assert.deepEqual(groupsOf(native).map(g => g.label), ['dsh · deepseek · chat'])
  const zcode = comboRowsOfExecutor(exec('zcode', ['low', 'high'].map(effort => combo('zcode', 'zcode', { model: CLI_DEFAULT_MODEL, effort }, { cliDefaultModel: 'glm-4.6' }))), NOW)
  assert.deepEqual(groupsOf(zcode).map(g => g.label), ['zcode · 当前默认模型：glm-4.6'])
  const custom = zcode.map((r, i) => ({ ...r, label: i === 0 ? 'Custom-A' : 'Custom-B' }))
  const g = groupsOf(custom)
  assert.equal(g.length, 1, '同一模型仍是一组')
  assert.equal(g[0]?.label, 'Custom-A', '后缀对不上：退化为第一行的完整标签（不丢行，design §9）')
})

// ---------------------------------------------------------------- 档次、额度、计数

test('FR-003：档次——各深度相同写那段文字；不同写「混合」，悬停提示逐个列「<深度>：<档次>」', TODO, async () => {
  const groupsOf = await load()
  const same = comboRowsOfExecutor(exec('codex', ['low', 'high'].map(effort => combo('codex', 'Codex', { model: 'a', effort, extra: { tier: { value: 'strong', source: 'auto', basis: 'b' } } }))), NOW)
  const g1 = groupsOf(same)[0]
  assert.equal(g1?.tierText, 'strong（自动）')
  assert.equal(g1?.tierTitle, undefined, '相同时没有明细')
  const mixed = comboRowsOfExecutor(exec('codex', [
    combo('codex', 'Codex', { model: 'o4', effort: 'low', extra: { tier: { value: 'economy', source: 'auto', basis: 'b' } } }),
    combo('codex', 'Codex', { model: 'o4', effort: 'high', extra: { tier: { value: 'strong', source: 'user', basis: '用户指定' } } }),
    combo('codex', 'Codex', { model: 'o4', effort: 'max' }),
  ]), NOW)
  const g2 = groupsOf(mixed)[0]
  assert.equal(g2?.tierText, '混合')
  const title = g2?.tierTitle ?? ''
  const at = ['low：economy', 'high：strong', 'max：未评级'].map(s => title.indexOf(s))
  assert.ok(at.every(i => i >= 0), `悬停明细逐个列出各深度：${title}`)
  assert.deepEqual([...at].sort((x, y) => x - y), at, '按组内行序')
})

test('FR-003：概览额度——各深度相同写该额度（即第一行的额度）；不同写「见展开」（mixed）；有深度打满时带「不足」态、悬停写明哪个深度', TODO, async () => {
  const groupsOf = await load()
  const reset = NOW + 3 * HOUR
  const sameRows = comboRowsOfExecutor(exec('codex', ['low', 'high'].map(effort => combo('codex', 'Codex', { model: 'a', effort })), { rateLimits: [{ label: '5h', usedPercent: 12, resetsAt: reset }] }), NOW)
  const same = groupsOf(sameRows)[0]
  assert.deepEqual(same?.quota, sameRows[0]?.quota, '相同时取第一行的额度')
  const win = (p: number) => ({ windows: [{ label: '5h', usedPercent: p, resetsAt: reset }] })
  const fullRows = comboRowsOfExecutor(exec('codex', [
    combo('codex', 'Codex', { model: 'o4', effort: 'low', extra: win(12) }), combo('codex', 'Codex', { model: 'o4', effort: 'high', extra: win(100) }),
  ]), NOW)
  assert.notEqual(fullRows[0]?.quota?.text, fullRows[1]?.quota?.text, '前提：两深度额度文字不同')
  const full = groupsOf(fullRows)[0]?.quota
  assert.ok(full !== undefined && 'mixed' in full, `不同时是 mixed：${JSON.stringify(full)}`)
  assert.equal(full.mixed, true)
  assert.equal(full.exhausted, true, '有深度打满：「不足」态')
  assert.match(full.title, /high/u, '悬停写明打满的深度')
  const partRows = comboRowsOfExecutor(exec('codex', [
    combo('codex', 'Codex', { model: 'o4', effort: 'low', extra: win(12) }), combo('codex', 'Codex', { model: 'o4', effort: 'high', extra: win(40) }),
  ]), NOW)
  const part = groupsOf(partRows)[0]?.quota
  assert.ok(part !== undefined && 'mixed' in part)
  assert.equal(part.exhausted, false, '没有深度打满：不带「不足」')
})

test('FR-004 / AC-004：组内可派工数；组内行数之和 = 输入行数，各组合恰在一个组里出现一次', TODO, async () => {
  const groupsOf = await load()
  const rows = comboRowsOfExecutor(exec('codex', [
    combo('codex', 'Codex', { model: 'a', effort: 'low' }), combo('codex', 'Codex', { model: 'a', effort: 'high', extra: { availability: 'unavailable', reason: '目录里没有该深度' } }),
    combo('codex', 'Codex', { model: 'b', effort: 'low', extra: { availability: 'unknown', reason: '目录未刷新' } }), combo('codex', 'Codex', { model: 'b', effort: 'high' }),
    combo('codex', 'Codex', { model: 'c' }),
  ]), NOW)
  const groups = groupsOf(rows)
  assert.deepEqual(groups.map(g => g.dispatchable), [1, 2, 1], '「目录未刷新」（未知）仍可派工')
  assert.equal(groups.reduce((n, g) => n + g.dispatchable, 0), rows.filter(r => r.dispatchable).length)
  assert.equal(groups.reduce((n, g) => n + g.rows.length, 0), rows.length)
  assert.deepEqual(groups.flatMap(g => refsOf(g.rows)).sort(), refsOf(rows).sort())
})

// ---------------------------------------------------------------- 组状态胶囊

test('FR-003：组状态胶囊四种——全部仅协调「仅协调」；全部不可派工且胶囊相同写该文字（执行器离线写「不可派工 · 执行器离线」）；部分不可派工「<k> 个不可派工」；否则没有', TODO, async () => {
  const groupsOf = await load()
  const base = comboRowsOfExecutor(exec('dsh-native', ['high', 'low'].map(effort => combo('dsh-native', 'dsh', { model: 'deepseek/chat', effort }))), NOW)
  const coord = groupsOf(base.map(r => ({ ...r, coordinatorOnly: true, dispatchable: false, overridable: false })))[0]
  assert.equal(coord?.tag?.kind, 'coordinator')
  assert.equal(coord?.tag?.text, '仅协调')

  const OFF = 'missing_binary：在 PATH 上找不到 zcode-app-cli'
  const offline = comboRowsOfExecutor(exec('zcode', ['low', 'high'].map(effort => combo('zcode', 'zcode', { model: 'glm-4.6', effort, extra: { availability: 'unavailable', reason: `执行器离线：${OFF}` } })), { online: false, reason: OFF }), NOW)
  const off = groupsOf(offline)[0]
  assert.equal(off?.tag?.kind, 'blocked')
  assert.equal(off?.tag?.text, '不可派工 · 执行器离线', '同 FR-002：组胶囊不带原因全文')
  assert.equal(off?.dispatchable, 0)

  const catalog = comboRowsOfExecutor(exec('codex', ['low', 'high'].map(effort => combo('codex', 'Codex', { model: 'a', effort, extra: { availability: 'unavailable', reason: '目录里没有该深度' } }))), NOW)
  assert.deepEqual([groupsOf(catalog)[0]?.tag?.kind, groupsOf(catalog)[0]?.tag?.text], ['blocked', '不可派工 · 目录里没有该深度'])

  const some = comboRowsOfExecutor(exec('codex', [
    combo('codex', 'Codex', { model: 'gpt-5.5', effort: 'low' }),
    combo('codex', 'Codex', { model: 'gpt-5.5', effort: 'high', extra: { availability: 'unavailable', reason: '目录里没有 high' } }),
    combo('codex', 'Codex', { model: 'gpt-5.5', effort: 'xhigh', extra: { availability: 'unavailable', reason: '目录里没有 xhigh' } }),
  ]), NOW)
  const g = groupsOf(some)[0]
  assert.equal(g?.tag?.kind, 'some-blocked')
  assert.equal(g?.tag?.text, '2 个不可派工')
  for (const why of ['目录里没有 high', '目录里没有 xhigh']) assert.ok((g?.tag?.title ?? '').includes(why), `悬停逐行列原因：${g?.tag?.title ?? ''}`)
  assert.deepEqual(g?.rows.map(r => r.reason), [undefined, '目录里没有 high', '目录里没有 xhigh'], '展开后各行照旧带原因')

  const ok = comboRowsOfExecutor(exec('codex', ['low', 'high'].map(effort => combo('codex', 'Codex', { model: 'a', effort }))), NOW)
  assert.equal(groupsOf(ok)[0]?.tag, undefined, '全部可派工：没有胶囊')
})

test('F048-CODE-001：部分不可派工且原因相同——仍写「<k> 个不可派工」，不写成那一行的胶囊文字（「全部不可派工」是前提）', TODO, async () => {
  const groupsOf = await load()
  const one = comboRowsOfExecutor(exec('codex', [
    combo('codex', 'Codex', { model: 'gpt-5.5', effort: 'low' }),
    combo('codex', 'Codex', { model: 'gpt-5.5', effort: 'high', extra: { availability: 'unavailable', reason: '目录里没有该深度' } }),
  ]), NOW)
  const g = groupsOf(one)[0]
  assert.equal(g?.tag?.kind, 'some-blocked')
  assert.equal(g?.tag?.text, '1 个不可派工')
  const same = comboRowsOfExecutor(exec('codex', [
    combo('codex', 'Codex', { model: 'gpt-5.5', effort: 'low' }),
    combo('codex', 'Codex', { model: 'gpt-5.5', effort: 'high', extra: { availability: 'unavailable', reason: '目录里没有该深度' } }),
    combo('codex', 'Codex', { model: 'gpt-5.5', effort: 'xhigh', extra: { availability: 'unavailable', reason: '目录里没有该深度' } }),
  ]), NOW)
  assert.equal(groupsOf(same)[0]?.tag?.text, '2 个不可派工', '两行原因相同、但还有一行可派工')
})

// ---------------------------------------------------------------- 排序

test('FR-003 排序（概览）：沿用可派工 → 不可派工 → 仅协调；组按其第一个组合的位置排，组内保持原顺序（跨桶的组排在第一个组合所在的桶）', TODO, async () => {
  const groupsOf = await load()
  const v = view([
    exec('codex', [
      combo('codex', 'Codex', { model: 'm1', effort: 'low' }),
      combo('codex', 'Codex', { model: 'm1', effort: 'high', extra: { availability: 'unavailable', reason: '目录里没有该深度' } }),
    ]),
    exec('zcode', ['low', 'high'].map(effort => combo('zcode', 'zcode', { model: 'glm-4.6', effort, extra: { availability: 'unavailable', reason: '执行器离线：未登录' } })), { online: false, reason: '未登录' }),
    exec('agy', [combo('agy', 'agy', { model: 'gpt-oss-120b' })]),
  ])
  const rows = comboRowsOf(v, NOW)
  assert.deepEqual(refsOf(rows), ['codex//m1/low', 'agy//gpt-oss-120b/', 'codex//m1/high', 'zcode//glm-4.6/low', 'zcode//glm-4.6/high', 'dsh-native/deepseek/chat'], '前提：现有排序')
  const groups = groupsOf(rows)
  assert.deepEqual(groups.map(g => refsOf(g.rows)), [
    ['codex//m1/low', 'codex//m1/high'],
    ['agy//gpt-oss-120b/'],
    ['zcode//glm-4.6/low', 'zcode//glm-4.6/high'],
    ['dsh-native/deepseek/chat'],
  ])
  assert.equal(groups[3]?.tag?.kind, 'coordinator', '仅协调排在最后')
})

test('FR-003 排序（adapter 页）：目录原序；同一模型的深度在目录里不相邻时，组排在第一次出现处、组内保持原顺序', TODO, async () => {
  const groupsOf = await load()
  const rows = comboRowsOfExecutor(exec('codex', [
    combo('codex', 'Codex', { model: 'm1', effort: 'low' }), combo('codex', 'Codex', { model: 'm2', effort: 'low' }),
    combo('codex', 'Codex', { model: 'm1', effort: 'high' }), combo('codex', 'Codex', { model: 'm3' }), combo('codex', 'Codex', { model: 'm2', effort: 'high' }),
  ]), NOW)
  const groups = groupsOf(rows)
  assert.deepEqual(groups.map(g => g.label), ['Codex · m1', 'Codex · m2', 'Codex · m3'])
  assert.deepEqual(groups.map(g => [...g.efforts]), [['low', 'high'], ['low', 'high'], ['默认']])
})

// ---------------------------------------------------------------- 规模（NFR-002 / AC-006）

test('NFR-002 / AC-006：200 个组合——分组对每个组合只访问一次（计数访问器），组数与计数守恒', TODO, async () => {
  const groupsOf = await load()
  const executors = ['codex', 'claude-code', 'opencode', 'zcode'].map(id => exec(id, [
    ...models7.flatMap(m => efforts7.map(effort => combo(id, id, { model: m, effort }))),
    combo(id, id, { model: 'solo' }),
  ]))
  const input = executors.flatMap(e => [...comboRowsOfExecutor(e, NOW)])
  assert.equal(input.length, 200, '前提：200 个组合')
  const reads = new Map<number, number>()
  const counted = new Proxy(input, {
    get(target, p, receiver) {
      if (typeof p === 'string' && /^\d+$/u.test(p)) reads.set(Number(p), (reads.get(Number(p)) ?? 0) + 1)
      return Reflect.get(target, p, receiver) as unknown
    },
  })
  const groups = groupsOf(counted)
  const off = input.map((_, i) => reads.get(i) ?? 0).flatMap((n, i) => n === 1 ? [] : [`#${String(i)}×${String(n)}`])
  assert.deepEqual(off, [], `每个组合恰好访问一次（一次遍历）：${off.slice(0, 10).join(' ')}`)
  assert.equal(groups.length, 4 * 7 + 4, '每个执行器 7 个多深度组 + 1 个单组合组')
  assert.equal(groups.reduce((n, g) => n + g.rows.length, 0), 200)
  assert.equal(groups.reduce((n, g) => n + g.dispatchable, 0), input.filter(r => r.dispatchable).length)
})

test('F048-CODE-002：深度标签上限——6 个全列；7 个列前 5 个 +「+2」、悬停列全部；视图只经 effortTagsOf 取（design §6）', async () => {
  const { effortTagsOf, EFFORT_TAG_LIMIT } = await import('../src/client/views/runtime/combo-groups.ts')
  assert.equal(EFFORT_TAG_LIMIT, 6)
  const six = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max']
  assert.deepEqual(effortTagsOf(six), { shown: six })
  const seven = [...six, 'auto']
  assert.deepEqual(effortTagsOf(seven), { shown: ['minimal', 'low', 'medium', 'high', 'xhigh', '+2'], title: seven.join(' · ') })
  const view = readFileSync(new URL('../src/client/views/runtime/combo-table.tsx', import.meta.url), 'utf8')
  assert.match(view, /effortTagsOf\(/u, '视图经纯模型取截断结果')
  assert.doesNotMatch(view, /EFFORT_TAG_LIMIT/u, '视图不自己按上限截断')
})
