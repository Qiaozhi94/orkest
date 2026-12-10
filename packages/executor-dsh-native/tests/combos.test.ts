/**
 * F041 T005 [TEST] / FR-001 / AC-001 —— 组合派生（design §3、DQ-003 / DQ-006）。
 *
 * 目录来自私有 profile 的 ACP `session/new` 回执广告的 `configOptions`：`model` 按 provider 分组、值是不透明的
 * `["<provider>","<model>"]`；`reasoning_effort`（category = `thought_level`）随当前模型声明，`""` = provider 缺省（不是一档）。
 * Orkest 侧的模型 id 是 `<provider>/<model>`（与 OpenCode 同一先例），组合标识 = `comboRefOf({ executorId: 'dsh-native', model, effort })`
 * = contracts `nativeComboRefOf`（与协调载体同一形态，DQ-006）。
 *
 * - provider 区分：两个 provider 下的同名模型是两个模型、两个组合（#8，不得合并）；
 * - 深度变体：每个模型按它自己广告的档位出深度组合；`""` 不出组合；
 * - 标识重启一致：同一份广告重读（读取顺序不同、显示名不同）得到同一组标识。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { comboRefOf, nativeComboRefOf } from '@qiaozhi/orkest-contracts'

import { DSH_NATIVE_DESCRIPTOR, acpModelValueOf, orkestModelOf, catalogOf } from '../src/index.ts'
import { dshConfigOptions } from './support/dsh-shapes.ts'

/** Core 的派生口径（combo-facts 的 variantsOf 同形）：每个模型一个无深度组合 + 每档一个。 */
function combosOf(catalog: ReturnType<typeof catalogOf>): string[] {
  return catalog.availableModels.flatMap(model => [
    comboRefOf({ executorId: DSH_NATIVE_DESCRIPTOR.id, model }),
    ...(catalog.modelEfforts?.[model]?.efforts ?? []).map(effort => comboRefOf({ executorId: DSH_NATIVE_DESCRIPTOR.id, model, effort })),
  ])
}

const TWO_PROVIDERS = [
  { provider: 'fake-probe', name: 'Fake Probe', models: [{ id: 'fake-model', name: 'Fake Model' }, { id: 'shared', name: 'Shared' }] },
  { provider: 'other', name: 'Other', models: [{ id: 'shared', name: 'Shared (other)' }] },
]

test('executor id 是 dsh-native、协议族 dsh_native（与运行时 tab、协调载体引用同 id）', () => {
  assert.equal(DSH_NATIVE_DESCRIPTOR.id, 'dsh-native')
  assert.equal(DSH_NATIVE_DESCRIPTOR.protocolFamily, 'dsh_native')
})

test('provider 区分：同名模型在两个 provider 下是两个模型、两个组合；模型 id = <provider>/<model>', () => {
  const catalog = catalogOf([dshConfigOptions({ providers: TWO_PROVIDERS, current: ['fake-probe', 'fake-model'], efforts: [] })])
  assert.deepEqual(catalog.availableModels, ['fake-probe/fake-model', 'fake-probe/shared', 'other/shared'])
  const refs = combosOf(catalog)
  assert.equal(new Set(refs).size, refs.length, '标识互不相同')
  assert.notEqual(comboRefOf({ executorId: 'dsh-native', model: 'fake-probe/shared' }), comboRefOf({ executorId: 'dsh-native', model: 'other/shared' }))
  assert.equal(catalog.defaultModel, 'fake-probe/fake-model', 'acp 行的缺省模型 = 回执的当前值')
})

test('深度变体：每个模型按自己广告的档位出深度组合；"" = provider 缺省，不是一档；与协调载体同一形态', () => {
  const catalog = catalogOf([
    dshConfigOptions({ providers: TWO_PROVIDERS, current: ['fake-probe', 'fake-model'], efforts: ['', 'low', 'high'] }),
    dshConfigOptions({ providers: TWO_PROVIDERS, current: ['other', 'shared'], efforts: ['', 'max'] }),
    dshConfigOptions({ providers: TWO_PROVIDERS, current: ['fake-probe', 'shared'], efforts: [''] }),
  ])
  assert.deepEqual(catalog.modelEfforts, { 'fake-probe/fake-model': { efforts: ['low', 'high'] }, 'other/shared': { efforts: ['max'] } })
  const refs = combosOf(catalog)
  assert.deepEqual(refs, [
    nativeComboRefOf({ provider: 'fake-probe', model: 'fake-model' }),
    nativeComboRefOf({ provider: 'fake-probe', model: 'fake-model', effort: 'low' }),
    nativeComboRefOf({ provider: 'fake-probe', model: 'fake-model', effort: 'high' }),
    nativeComboRefOf({ provider: 'fake-probe', model: 'shared' }),
    nativeComboRefOf({ provider: 'other', model: 'shared' }),
    nativeComboRefOf({ provider: 'other', model: 'shared', effort: 'max' }),
  ])
})

test('标识重启一致：同一份广告换读取顺序、换显示名重读，得到同一组标识', () => {
  const first = combosOf(catalogOf([
    dshConfigOptions({ providers: TWO_PROVIDERS, current: ['fake-probe', 'fake-model'], efforts: ['', 'low', 'high'] }),
    dshConfigOptions({ providers: TWO_PROVIDERS, current: ['other', 'shared'], efforts: ['', 'max'] }),
  ]))
  const renamed = TWO_PROVIDERS.map(p => ({ ...p, name: `${p.name}!`, models: p.models.map(m => ({ ...m, name: `${m.name}?` })) }))
  const second = combosOf(catalogOf([
    dshConfigOptions({ providers: renamed, current: ['other', 'shared'], efforts: ['', 'max'] }),
    dshConfigOptions({ providers: renamed, current: ['fake-probe', 'fake-model'], efforts: ['', 'low', 'high'] }),
  ]))
  assert.deepEqual(second.toSorted(), first.toSorted())
})

test('ACP 值 ↔ Orkest 模型 id：按广告里的原值往返；模型 id 自带 / 也不串 provider', () => {
  const options = dshConfigOptions({ providers: [{ provider: 'or', name: 'OR', models: [{ id: 'anthropic/x', name: 'X' }] }], current: ['or', 'anthropic/x'], efforts: [] })
  const value = acpModelValueOf('or/anthropic/x', options)
  assert.equal(value, JSON.stringify(['or', 'anthropic/x']))
  assert.equal(orkestModelOf(value), 'or/anthropic/x')
  assert.equal(acpModelValueOf('nope/none', options), undefined, '不在广告里即没有对应值（不猜）')
  assert.equal(orkestModelOf('not-json'), undefined)
})

test('BUG-20261206003：显示名去掉括号里的 1M 与能力说明；非 1M 的上下文写在后面', async () => {
  const { nativeModelLabelOf } = await import('../src/index.ts')
  assert.equal(nativeModelLabelOf('DeepSeek V4.1 Flash (1M, vision, recommended)'), 'DeepSeek V4.1 Flash')
  assert.equal(nativeModelLabelOf('MiMo V2.6 Pro (1M, vision, no minimal/xhigh)'), 'MiMo V2.6 Pro')
  assert.equal(nativeModelLabelOf('Qwen Coder (256K, text)'), 'Qwen Coder · 256K')
  assert.equal(nativeModelLabelOf('GLM-5.3 Flash'), 'GLM-5.3 Flash', '没有括号原样')
  assert.equal(nativeModelLabelOf('Beam (free tier)'), 'Beam', '括号第一项不是大小：只去括号')
})

test('BUG-20261206003：provider 显示名取 ACP 分组名；显示名进 displayLabels；默认 = 回执当前值', () => {
  const providers = [
    { provider: 'opencode-go', name: 'OpenCode Go', models: [{ id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash (1M, vision, recommended)' }] },
    { provider: 'deepseek-official', name: 'DeepSeek', models: [{ id: 'deepseek-v4-flash', name: 'DeepSeek V4 Flash (256K)' }] },
  ]
  const catalog = catalogOf([dshConfigOptions({ providers, current: ['opencode-go', 'deepseek-v4.1-flash'], efforts: [] })])
  assert.deepEqual(catalog.providers, { 'opencode-go/deepseek-v4.1-flash': 'OpenCode Go', 'deepseek-official/deepseek-v4-flash': 'DeepSeek' })
  assert.deepEqual(catalog.displayLabels, { 'opencode-go/deepseek-v4.1-flash': 'DeepSeek V4.1 Flash', 'deepseek-official/deepseek-v4-flash': 'DeepSeek V4 Flash · 256K' })
  assert.equal(catalog.defaultModel, 'opencode-go/deepseek-v4.1-flash')
})
