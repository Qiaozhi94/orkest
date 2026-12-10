/**
 * F050 验收轨（Phase 0，按 spec / design §8 立红灯）。
 * 验收轨补充假设（实现轨照此实现）：
 * 1. RuntimeInfoProvider.local 以注册 descriptor.id 覆盖 probe 与 runtimeInfo 的错误 executorId。
 * 2. catalogOf / variantsOf 的组合引用沿用修正后的 runtime executorId，两个账号同批存在。
 * 被测模块仅在用例内动态加载；转绿只移除 todo，不改断言。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { load, registryPair, info } from '../../../tests/support/f050-harness.ts'
import type { RuntimeInfo } from '../../../tests/support/f050-api.ts'


const provider = async (registry: unknown) => {
  const { RuntimeInfoProvider } = await load<{ RuntimeInfoProvider: new (o: unknown) => { local(): Promise<RuntimeInfo> } }>('packages/executor-shared/src/runtime.ts', ['RuntimeInfoProvider'])
  return new RuntimeInfoProvider({ runtimeId: 'local', executors: registry })
}
test('AC-002：只把 work 的探测 id 错报为 agy，运行时仍恰有 agy / agy-work', async () => {
  const h = await registryPair()
  h.b.probe = async () => ({ executorId: 'agy', state: 'online', capabilities: {}, reasons: {}, observedAt: 10 })
  h.b.runtimeInfo = async () => info('agy')
  const runtime = await (await provider(h.registry)).local()
  assert.deepEqual(runtime.adapters.map(a => a.executorId), ['agy', 'agy-work'])
  const { comboRefOf } = await import('@qiaozhi/orkest-contracts')
  assert.equal(new Set(runtime.adapters.map(a => comboRefOf({ executorId: a.executorId, model: 'gemini-4-neon' }))).size, 2)
})
test('AC-002：同一输入仅 runtimeInfo id 改错，组合 ref 仍逐字相同', async () => {
  const h = await registryPair()
  const read = async () => (await (await provider(h.registry)).local()).adapters.map(a => a.executorId)
  const good = await read()
  h.b.runtimeInfo = async () => info('错误的执行器')
  assert.deepEqual(await read(), good)
})
