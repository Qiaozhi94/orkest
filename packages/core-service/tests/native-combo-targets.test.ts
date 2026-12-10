/**
 * F041 T009 / FR-001 / AC-001 —— 派工目标清单纳入原生组合（`combo-facts.ts`）：dsh 原生成员执行器与其它执行器同一条路径进清单，
 * 没有「原生不是派工目标」的分支——它在线且目录已验证就出组合，不可用就不出（协调载体另走 `ctx.llm`，不因此变化）。
 *
 * 运行时信息的形状取自 `executor-dsh-native` 的 `runtimeInfo`：`availableModels` 是 `<provider>/<model>`，深度按模型；
 * 组合标识 = contracts `nativeComboRefOf`（与协调载体引用同一形态，DQ-006）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { nativeComboRefOf } from '@qiaozhi/orkest-contracts'
import type { AdapterRuntimeInfo, ExecutorListing, RuntimeInfo } from '@qiaozhi/orkest-contracts'

import { ComboFactsSource } from '../src/combo-facts.ts'
import { executorDisplayNameOf } from '../src/wiring.ts'

function sourceOf(adapter: () => AdapterRuntimeInfo): ComboFactsSource {
  return new ComboFactsSource({
    executors: { list: async (): Promise<readonly ExecutorListing[]> => { const a = adapter(); return [{ descriptor: { id: a.executorId, ownerPackage: '@qiaozhi/orkest-executor-dsh-native', protocolFamily: 'dsh_native' }, capabilities: { executorId: a.executorId, state: a.state, bits: {} as never, details: [], mismatches: [] }, sealed: false } as ExecutorListing] } },
    runtimes: { local: async (): Promise<RuntimeInfo> => ({ runtimeId: 'local', hostname: 'h', kind: 'local', state: 'online', observedAt: 1, adapters: [adapter()] }) },
    displayNames: new Map([['dsh-native', 'dsh']]), displayNameOf: () => 'dsh',
  })
}

const ONLINE: AdapterRuntimeInfo = {
  executorId: 'dsh-native', runtimeId: 'local', state: 'online', catalog: { state: 'verified' },
  availableModels: ['deepseek-official/deepseek-v4-pro', 'other/deepseek-v4-pro'], modelEfforts: { 'deepseek-official/deepseek-v4-pro': { efforts: ['high'] } }, defaultModel: 'deepseek-official/deepseek-v4-pro', observedAt: 1,
}

test('原生成员执行器在线：每个 provider × 模型（× 深度）都进派工目标清单；同名模型按 provider 区分；标识 = nativeComboRefOf；不可封闭', async () => {
  const source = sourceOf(() => ONLINE)
  await source.probeOnce()
  const facts = await source.verified()
  assert.deepEqual(facts.map(f => f.comboRef), [
    nativeComboRefOf({ provider: 'deepseek-official', model: 'deepseek-v4-pro' }),
    nativeComboRefOf({ provider: 'deepseek-official', model: 'deepseek-v4-pro', effort: 'high' }),
    nativeComboRefOf({ provider: 'other', model: 'deepseek-v4-pro' }),
  ])
  assert.ok(facts.every(f => f.available && f.executorId === 'dsh-native' && f.sealed === false))
  assert.ok(facts[0]!.label.startsWith('dsh'), facts[0]!.label)
})

test('原生成员执行器不可用（provider 列不出 / 核验不过）：不出组合（不计入派工目标；协调载体另走 ctx.llm）', async () => {
  const source = sourceOf(() => ({ executorId: 'dsh-native', runtimeId: 'local', state: 'offline', reason: 'protocol：原生成员的隔离核验尚未接入（F041 T015）', observedAt: 1 }))
  await source.probeOnce()
  assert.deepEqual(await source.verified(), [])
})

test('F041 T018 / UX-001：经 Core 的执行器显示名表，原生组合名是「dsh · <provider> · <模型> [· <深度>]」（派工菜单、推荐卡与载体选择器同一显示名）', async () => {
  const source = new ComboFactsSource({
    executors: { list: async (): Promise<readonly ExecutorListing[]> => [{ descriptor: { id: 'dsh-native', ownerPackage: '@qiaozhi/orkest-executor-dsh-native', protocolFamily: 'dsh_native' }, capabilities: { executorId: 'dsh-native', state: 'online', bits: {} as never, details: [], mismatches: [] }, sealed: false } as ExecutorListing] },
    runtimes: { local: async (): Promise<RuntimeInfo> => ({ runtimeId: 'local', hostname: 'h', kind: 'local', state: 'online', observedAt: 1, adapters: [ONLINE] }) },
    displayNames: new Map(), displayNameOf: executorDisplayNameOf,
  })
  await source.probeOnce()
  assert.deepEqual((await source.verified()).map(f => f.label), ['dsh · deepseek-official · deepseek-v4-pro', 'dsh · deepseek-official · deepseek-v4-pro · high', 'dsh · other · deepseek-v4-pro'])
})
