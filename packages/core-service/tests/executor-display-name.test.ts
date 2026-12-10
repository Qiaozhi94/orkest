/**
 * F050 验收轨（Phase 0，按 spec / design §8 立红灯）。
 * 验收轨补充假设（实现轨照此实现）：
 * 1. descriptor.displayName 优先于内置 fallback；ComboFactsSource 与 createCoreFacade 共用该口径。
 * 2. 新名只影响当前组合，历史 Dispatch 的 combo_snapshot 原样保留；移除原因含 agy 账号 work 已移除。
 * 被测模块仅在用例内动态加载；转绿只移除 todo，不改断言。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { load } from '../../../tests/support/f050-harness.ts'
import { coreHarness } from '../../../tests/support/f050-core.ts'


test('AC-002：描述符显示名进 Core 组合名，fallback 不覆盖配置', async () => {
  const h = await coreHarness()
  const read = await h.facts.read()
  const work = read.combos.filter(c => c.executorId === 'agy-work')
  assert.ok(work.length > 0)
  for (const c of work) assert.match(c.label, /^agy（工作号） · /u)
  const v = await h.source.view()
  assert.equal(v.executors.find(e => e.executorId === 'agy-work')?.displayName, 'agy（工作号）')
})
test('AC-005：账号移除的不可派工原因写账号 id，已冻结的历史组合名不变', async t => {
  const { coreFixture } = await import('./support/core.ts')
  const { FakeExecutors } = await import('./support/fake-executors.ts')
  const { fakeScratch } = await import('./support/fake-scratch.ts')
  const { createCoreFacade } = await load<typeof import('../src/wiring.ts')>('packages/core-service/src/wiring.ts', ['createCoreFacade'])
  const f = await coreFixture(); const executors = new FakeExecutors()
  executors.register('agy-work')
  const local = executors.local.bind(executors)
  executors.local = async () => {
    const runtime = await local()
    return { ...runtime, adapters: [...runtime.adapters, { executorId: 'agy-work', runtimeId: 'local', state: 'online', catalog: { state: 'verified' }, availableModels: ['gemini-4-neon'], observedAt: 10 }] }
  }
  const original = executors.list.bind(executors)
  executors.list = async () => (await original()).map(l => l.descriptor.id === 'agy-work' ? { ...l, descriptor: { ...l.descriptor, displayName: 'agy（工作号）' } } : l)
  const core = await createCoreFacade({ store: f.store, operations: f.operations, executors, runtimes: executors, readSessionEvents: executors.readSessionEvents, subscribeChanges: () => () => undefined, fallbackWorkspace: '/repo', scratch: fakeScratch(), now: f.now, comboFactsTtlMs: 0 })
  t.after(async () => { core.close(); await f.close() })
  const combos = (await core.combos()).filter(c => c.executorId === 'agy-work')
  assert.ok(combos.length > 0)
  const ref = combos[0]!.comboRef
  assert.match(combos[0]!.comboLabel, /^agy（工作号）/u)
  const { room } = await core.tasks.createTask({ goal: '历史快照验收', idempotencyKey: 'f050-task' })
  const sent = await core.dispatch.send({ roomId: room.room_id, clientMessageId: 'f050-before', body: '第一条', mentions: [{ comboRef: ref }], mode: 'implement' })
  assert.ok(sent.ok)
  assert.ok(sent.dispatches.length > 0)
  const historical = structuredClone(sent.dispatches[0]!.combo_snapshot)
  executors.unregister('agy-work')
  const after = await core.combos()
  assert.equal(after.some(c => c.comboRef === ref), false)
  const rejected = await core.dispatch.send({ roomId: room.room_id, clientMessageId: 'f050-after', body: '第二条', mentions: [{ comboRef: ref }], mode: 'implement' })
  assert.equal(rejected.ok, false)
  if (!rejected.ok) assert.match(rejected.message, /agy 账号 work 已移除/u)
  assert.deepEqual(f.store.get('dispatches', sent.dispatches[0]!.dispatch_id)?.combo_snapshot, historical)
})
