/**
 * F050 验收轨（Phase 0，按 spec / design §8 立红灯）。
 * 验收轨补充假设（实现轨照此实现）：
 * 1. RuntimeInfoProvider.local({force?,executorIds?}) 只探测并返回指定 id；ExecutorRegistry.list({refreshIds?}) 其余取缓存。
 * 2. [] 表示没有目标，undefined 为全量；并发定向与全量同 id 合流，按计数器验证零额外探测。
 * 被测模块仅在用例内动态加载；转绿只移除 todo，不改断言。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { load, registryPair, deferred, info } from '../../../tests/support/f050-harness.ts'
import type { RuntimeInfo, ExecutorListing } from '../../../tests/support/f050-api.ts'


async function harness() {
  const h = await registryPair()
  type Provider = { local(o?: { force?: boolean; executorIds?: string[] }): Promise<RuntimeInfo> }
  const { RuntimeInfoProvider } = await load<{ RuntimeInfoProvider: new(o: unknown) => Provider }>('packages/executor-shared/src/runtime.ts', ['RuntimeInfoProvider'])
  const p = new RuntimeInfoProvider({ runtimeId: 'local', executors: h.registry })
  const list = (o?: { refreshIds?: string[] }) => (h.registry.list as unknown as (o?: {refreshIds?: string[]}) => Promise<ExecutorListing[]>)(o)
  await p.local(); await list()
  return { ...h, p, list }
}
test('AC-004：定向 local 只返回 work，缺省 prepareLaunch / probe / runtimeInfo 零调用', async () => {
  const h = await harness(); let aRuntime = 0; let bRuntime = 0
  h.a.runtimeInfo = async () => { aRuntime++; return info('agy') }
  h.b.runtimeInfo = async () => { bRuntime++; return info('agy-work') }
  const counts = [h.a.probeCalls, h.b.probeCalls]
  const r = await h.p.local({ force: true, executorIds: ['agy-work'] })
  assert.deepEqual(r.adapters.map(a => a.executorId), ['agy-work'])
  assert.equal(h.a.probeCalls, counts[0]); assert.equal(h.b.probeCalls, counts[1]! + 1)
  assert.equal(aRuntime, 0); assert.equal(bRuntime, 1)
})
test('AC-004：能力 list 只 refresh work，缺省能力取缓存、完整清单仍含两账号', async () => {
  const h = await harness(); const counts = [h.a.probeCalls, h.b.probeCalls]
  const rows = await h.list({ refreshIds: ['agy-work'] })
  assert.deepEqual(rows.map(l => l.descriptor.id), ['agy', 'agy-work'])
  assert.equal(h.a.probeCalls, counts[0]); assert.equal(h.b.probeCalls, counts[1]! + 1)
})
test('AC-004：空目标零探测，无参仍探测全部', async () => {
  const h = await harness(); const counts = [h.a.probeCalls, h.b.probeCalls]
  assert.deepEqual((await h.p.local({ force: true, executorIds: [] })).adapters, [])
  assert.deepEqual([h.a.probeCalls, h.b.probeCalls], counts)
  const all = await h.p.local({ force: true })
  assert.equal(all.adapters.length, 2)
  assert.equal(h.a.probeCalls, counts[0]! + 1); assert.equal(h.b.probeCalls, counts[1]! + 1)
})
test('AC-004：定向检查与全量检查同时在途，同 id 合流一次', async () => {
  const h = await harness(); const gate = deferred(); let calls = 0
  h.b.probe = async () => { calls++; await gate.promise; return { executorId: 'agy-work', state: 'online', capabilities: {}, reasons: {}, observedAt: 10 } }
  const one = h.p.local({ force: true, executorIds: ['agy-work'] })
  const all = h.p.local({ force: true })
  gate.resolve(); await Promise.all([one, all]); assert.equal(calls, 1)
})
