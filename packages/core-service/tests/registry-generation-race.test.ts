/**
 * F050-CODE-002（代码检视 Round 1）：同 id 删后加回时，旧一代挂着的探测晚到不得落进 Core——不得覆盖新一代的读数、
 * 不得让新注册的账号从运行时视图与组合里消失（design §5「注册代号」，静默失效 #54）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { deferred, info, settle } from '../../../tests/support/f050-harness.ts'
import { agyAdapter, reviewFixture } from './f050-review-fixtures.ts'

test('F050-CODE-002：旧代 runtimeInfo 挂起 → 删除 → 同 id 加回 → 定向查到新代 → 放行旧代：Core 仍是新代读数', async t => {
  const h = await reviewFixture()
  t.after(() => { h.source.close() })
  const entered = deferred()
  const release = deferred()
  h.b.runtimeInfo = async () => { entered.resolve(); await release.promise; return info('agy-work', { availableModels: ['OLD-LATE'] }) }
  const pending = h.facts.probeOnce()
  await entered.promise
  h.off()
  await settle()
  h.registry.register(agyAdapter('agy-work', 'agy（新代）', 'NEW'))
  await settle()
  await h.facts.probeFresh('agy-work')
  release.resolve()
  await pending
  const view = await h.source.view()
  const row = view.executors.find(e => e.executorId === 'agy-work')
  assert.ok(row, '新注册的账号仍在运行时视图里')
  assert.equal(row.displayName, 'agy（新代）')
  assert.deepEqual(h.facts.lastProbe()?.runtime.adapters.find(a => a.executorId === 'agy-work')?.availableModels, ['NEW'])
  const models = (await h.facts.read()).combos.filter(c => c.executorId === 'agy-work').map(c => c.model)
  assert.ok(models.length > 0)
  assert.deepEqual([...new Set(models)], ['NEW'])
})

test('F050-CODE-002（Round 2）：换代前已在等的 read({ force }) 拿到的也是当前代读数，不是作废的旧批次', async t => {
  const h = await reviewFixture()
  t.after(() => { h.source.close() })
  const entered = deferred()
  const release = deferred()
  h.b.runtimeInfo = async () => info('agy-work', { availableModels: ['OLD-ACCOUNT'] })
  h.a.runtimeInfo = async () => { entered.resolve(); await release.promise; return info('agy') }
  const oldRead = h.facts.read({ force: true })
  await entered.promise
  h.off()
  await settle()
  h.registry.register(agyAdapter('agy-work', 'agy（新代）', 'NEW'))
  await settle()
  await h.facts.probeFresh('agy-work')
  release.resolve()
  const r = await oldRead
  const models = r.combos.filter(c => c.executorId === 'agy-work').map(c => c.model)
  assert.ok(models.length > 0, '旧等待方也看得到已加回的 work')
  assert.deepEqual([...new Set(models)], ['NEW'])
})

test('F050-CODE-002（Round 2）：旧代定向检查挂着时换代，新代的定向检查另起一次（不复用旧 Promise），新适配器真被强制探测', async t => {
  const h = await reviewFixture()
  t.after(() => { h.source.close() })
  const entered = deferred()
  const release = deferred()
  const base = h.b.probe.bind(h.b)
  h.b.probe = async (o?: { force?: boolean }) => { if (o?.force === true) { entered.resolve(); await release.promise } return base(o) }
  const old = h.facts.probeFresh('agy-work')
  await entered.promise
  h.off()
  await settle()
  const fresh = agyAdapter('agy-work', 'agy（新代）', 'NEW')
  let forced = 0
  const freshProbe = fresh.probe.bind(fresh)
  fresh.probe = async (o?: { force?: boolean }) => { if (o?.force === true) forced++; return freshProbe(o) }
  h.registry.register(fresh)
  await settle()
  const now = h.facts.probeFresh('agy-work')
  assert.notEqual(now, old, '新代定向检查不复用旧代在途的那一次')
  release.resolve()
  const [oldResult] = await Promise.all([old, now])
  assert.ok(forced >= 1, '新适配器被强制探测')
  assert.deepEqual(oldResult.runtime.adapters.find(x => x.executorId === 'agy-work')?.availableModels, ['NEW'], '旧代定向检查的等待方拿到的也是当前代读数')
  assert.deepEqual(h.facts.lastProbe()?.runtime.adapters.find(a => a.executorId === 'agy-work')?.availableModels, ['NEW'])
})

test('F050-CODE-006：同一轮通知里删掉 work 又以同 id 加回新对象（顺带改名），按换代重建——不走只改名的捷径', async t => {
  const h = await reviewFixture()
  t.after(() => { h.source.close() })
  const before = h.localCalls()
  h.off()
  h.registry.register(agyAdapter('agy-work', 'agy（新代）', 'NEW'))
  await settle()
  const view = await h.source.view()
  assert.ok(h.localCalls() > before, '换代要重新探测')
  assert.equal(view.executors.find(e => e.executorId === 'agy-work')?.displayName, 'agy（新代）')
  const models = (await h.facts.read()).combos.filter(c => c.executorId === 'agy-work').map(c => c.model)
  assert.ok(models.length > 0)
  assert.deepEqual([...new Set(models)], ['NEW'])
})

test('F050-CODE-002（Round 3）：总上限截断分支——旧批次被截断时已换代，旧等待方转去等当前代批次，拿到的清单是新代', async t => {
  const h = await reviewFixture({ totalTimeoutMs: 20 })
  t.after(() => { h.source.close() })
  const hang = deferred()
  h.b.runtimeInfo = async () => { await hang.promise; return info('agy-work', { availableModels: ['OLD'] }) }
  const oldWait = h.facts.probeOnce()
  await settle()
  h.off()
  const fresh = agyAdapter('agy-work', 'agy（新代）', 'NEW')
  fresh.runtimeInfo = async () => { await hang.promise; return info('agy-work', { availableModels: ['NEW'] }) }
  h.registry.register(fresh)
  await settle()
  const r = await oldWait
  hang.resolve()
  assert.equal((r.listings.find(l => l.descriptor.id === 'agy-work')?.descriptor as { displayName?: string } | undefined)?.displayName, 'agy（新代）')
})

test('F050-CODE-007：Core 先于执行器起来（live 为空）——首次探测后的普通成员活动通知不触发全量重探', async t => {
  const h = await reviewFixture({ registerAfterSource: true })
  t.after(() => { h.source.close() })
  const before = h.localCalls()
  h.provider.notifyChanged()
  await settle()
  await h.source.view()
  assert.equal(h.localCalls(), before, '成员活动不算注册变化')
})

test('F050-CODE-008：首次探测在途时 work 被删后以同名同 id 加回——这批作废、改取新代，之后成员活动也不会把旧目录留下', async t => {
  const h = await reviewFixture({ skipInitialProbe: true })
  t.after(() => { h.source.close() })
  const hang = deferred()
  h.a.runtimeInfo = async () => { await hang.promise; return info('agy') }
  h.b.runtimeInfo = async () => info('agy-work', { availableModels: ['OLD'] })
  const first = h.facts.probeOnce()
  await settle()
  h.off()
  h.registry.register(agyAdapter('agy-work', 'agy（旧名）', 'NEW'))
  await settle()
  hang.resolve()
  await first
  h.provider.notifyChanged()
  await settle()
  await h.source.view()
  assert.deepEqual(h.facts.lastProbe()?.runtime.adapters.find(a => a.executorId === 'agy-work')?.availableModels, ['NEW'])
  const models = (await h.facts.read()).combos.filter(c => c.executorId === 'agy-work').map(c => c.model)
  assert.ok(models.length > 0)
  assert.deepEqual([...new Set(models)], ['NEW'])
})

