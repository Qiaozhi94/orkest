/**
 * F050 验收轨（Phase 0，按 spec / design §8 立红灯）。
 * 验收轨补充假设（实现轨照此实现）：
 * 1. subscribeRuntime 通知后 RuntimeViewSource 重建当前注册集合，ComboFactsSource 最近/已验证探测同步失效。
 * 2. 不叠加旧 executor；同 id 新注册显示名/模型按新快照，历史快照对象不回填。
 * 被测模块仅在用例内动态加载；转绿只移除 todo，不改断言。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { info, listing } from '../../../tests/support/f050-harness.ts'
import { coreHarness } from '../../../tests/support/f050-core.ts'


test('AC-005：删除 work 推变化，无需刷新页面即从视图与组合菜单同时移除', async () => {
  const h = await coreHarness(); const before = await h.source.view(); let pushes = 0
  h.source.onChange(() => { pushes++ })
  assert.ok(before.executors.some(e => e.executorId === 'agy-work'))
  assert.ok((await h.facts.read()).combos.some(c => c.executorId === 'agy-work'))
  h.state.adapters = [info('agy')]; h.state.listings = [listing('agy')]; await h.changed()
  const after = await h.source.view()
  assert.deepEqual(after.executors.map(e => e.executorId), ['agy'])
  assert.equal((await h.facts.read()).combos.some(c => c.executorId === 'agy-work'), false)
  assert.ok(pushes > 0)
  assert.ok(before.executors.some(e => e.executorId === 'agy-work'), '已读旧快照不可被原地改写')
})
test('AC-005：新增与改名推送后立即可见，同 id 加回不复用旧目录缓存', async () => {
  const h = await coreHarness(); const old = await h.facts.read(); const historical = structuredClone(old.combos)
  h.state.listings = [listing('agy')]; h.state.adapters = [info('agy')]; await h.changed()
  h.state.listings.push(listing('agy-work', 'agy（新名）'))
  h.state.adapters.push(info('agy-work', { availableModels: ['新模型'] })); await h.changed()
  const rows = (await h.source.view()).executors
  assert.equal(rows.find(e => e.executorId === 'agy-work')?.displayName, 'agy（新名）')
  const work = (await h.facts.read()).combos.filter(c => c.executorId === 'agy-work'); assert.ok(work.length > 0)
  for (const c of work) { assert.equal(c.model, '新模型'); assert.match(c.label, /^agy（新名）/u) }
  assert.deepEqual(old.combos, historical)
})
