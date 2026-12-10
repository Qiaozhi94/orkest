/**
 * F050 验收轨（Phase 0，按 spec / design §8 立红灯）。
 * 验收轨补充假设（实现轨照此实现）：
 * 1. 同 id 删后加回的旧 unregister 闭包不能删除新注册；AdapterRegistry 与 ExecutorRegistry 都遵守。
 * 2. 新一代注册不得复用旧探测 / 缓存，晚到结果按注册代号丢弃。
 * 被测模块仅在用例内动态加载；转绿只移除 todo，不改断言。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { load, registryPair, deferred, info } from '../../../tests/support/f050-harness.ts'


test('AC-005：ExecutorRegistry 的旧注销函数不能删同 id 新注册', async () => {
  const h = await registryPair(); h.off(); const fresh = h.make('agy-work'); h.registry.register(fresh)
  h.off(); assert.equal(h.registry.adapter('agy-work'), fresh)
  assert.equal(h.registry.adapter('agy'), h.a)
})
test('AC-005：AdapterRegistry 的旧注销函数不能删同 id 新注册', async () => {
  const { AdapterRegistry } = await load<typeof import('../src/adapter-registry.ts')>('packages/executor-shared/src/adapter-registry.ts', ['AdapterRegistry'])
  const h = await registryPair(); const r = new AdapterRegistry(() => undefined)
  r.register(h.a); const off = r.register(h.b); off(); const fresh = h.make('agy-work'); r.register(fresh); off()
  assert.equal(r.adapter('agy-work'), fresh); assert.equal(r.adapter('agy'), h.a)
})
test('AC-005：旧代 probe 挂起，删除加回新代探测后放行，lastProbe 保留新代', async () => {
  const { AdapterRegistry } = await load<typeof import('../src/adapter-registry.ts')>('packages/executor-shared/src/adapter-registry.ts', ['AdapterRegistry'])
  const h = await registryPair(); const gate = deferred(); const entered = deferred(); const r = new AdapterRegistry(() => undefined)
  h.b.probe = async () => { entered.resolve(); await gate.promise; return { executorId: 'agy-work', state: 'offline', offlineReason: '旧代', capabilities: {}, reasons: {}, observedAt: 1 } }
  const off = r.register(h.b); const old = r.ensureProbed('agy-work'); await entered.promise; off()
  const fresh = h.make('agy-work'); r.register(fresh); await r.ensureProbed('agy-work'); gate.resolve(); await old
  assert.equal(r.lastProbe('agy-work')?.state, 'online'); assert.equal(r.lastProbe('agy-work')?.observedAt, 10)
})
test('AC-005：运行时旧代 runtimeInfo 晚到不得污染同 id 新句柄缓存', async () => {
  const h = await registryPair(); const gate = deferred(); const entered = deferred()
  h.b.runtimeInfo = async () => { entered.resolve(); await gate.promise; return info('agy-work', { availableModels: ['旧模型'] }) }
  const { RuntimeInfoProvider } = await load<typeof import('../src/runtime.ts')>('packages/executor-shared/src/runtime.ts', ['RuntimeInfoProvider'])
  const p = new RuntimeInfoProvider({ runtimeId: 'local', executors: h.registry })
  const old = p.local(); await entered.promise; h.off()
  const fresh = h.make('agy-work'); fresh.runtimeInfo = async () => info('agy-work', { availableModels: ['新模型'] }); h.registry.register(fresh)
  const newer = p.local({ force: true }); gate.resolve(); await Promise.all([old, newer])
  const now = await p.local(); assert.deepEqual(now.adapters.find(a => a.executorId === 'agy-work')?.availableModels, ['新模型'])
})
