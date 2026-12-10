/**
 * F050 验收轨（Phase 0，按 spec / design §8 立红灯）。
 * 验收轨补充假设（实现轨照此实现）：
 * 1. RuntimeViewSource.recheck(id?) → ComboFactsSource.probeFresh(id?)，只替换目标 listing/runtime/verifiedAt。
 * 2. remote.recheckRuntime 参数须透传；用 Core 事实与视图测试范围与保留值，源码仅检查 RPC 接线。
 * 3. 通过 allowStale 的 waited 判断非目标 verifiedAt 未更新，注入 now 不依赖墙钟。
 * 被测模块仅在用例内动态加载；转绿只移除 todo，不改断言。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { ROOT } from '../../../tests/support/f050-harness.ts'
import { coreHarness } from '../../../tests/support/f050-core.ts'


test('AC-004：work 定向检查透传两个服务范围，缺省读数与 observedAt 完全不变', async () => {
  const h = await coreHarness(); const before = await h.source.view()
  const a = before.executors.find(e => e.executorId === 'agy'); assert.ok(a)
  h.state.now = 20; h.replace('agy', { availableModels: ['不应读到'], observedAt: 20 })
  h.replace('agy-work', { availableModels: ['新模型'], observedAt: 20 })
  h.calls.local.length = 0; h.calls.list.length = 0
  await h.source.recheck('agy-work')
  assert.deepEqual(h.calls.local, [{ force: true, executorIds: ['agy-work'] }])
  assert.deepEqual(h.calls.list, [{ refreshIds: ['agy-work'] }])
  const after = await h.source.view()
  assert.deepEqual(after.executors.find(e => e.executorId === 'agy'), a)
  assert.ok(after.executors.find(e => e.executorId === 'agy-work')?.combos.some(c => c.model === '新模型'))
})
test('AC-004：仅定向目标的 verifiedAt 更新，其它账号到期仍等待探测', async () => {
  const h = await coreHarness()
  h.state.now = 1000; await h.facts.probeFresh('agy-work')
  const recent = await h.facts.read({ allowStale: 100, executors: ['agy-work'] })
  assert.equal(recent.waited, false)
  const old = await h.facts.read({ allowStale: 100, executors: ['agy'] })
  assert.equal(old.waited, true)
})
test('AC-004：无参概览重新检查仍全量，两个账号读数一起更新', async () => {
  const h = await coreHarness(); h.state.now = 30
  h.replace('agy', { observedAt: 30 }); h.replace('agy-work', { observedAt: 30 })
  h.calls.local.length = 0; await h.source.recheck()
  const read = h.calls.local[0]
  assert.equal(h.calls.local.length, 1)
  assert.ok(read?.force === true && read.executorIds === undefined)
  assert.ok('onAdapter' in read && typeof read.onAdapter === 'function')
  const rows = (await h.source.view()).executors; assert.equal(rows.length, 2)
  for (const e of rows) assert.equal(e.observedAt, 30)
})
test('AC-004：RPC 接线不丢 executorId，禁止仅调用无参 recheck', () => {
  const code = readFileSync(new URL('packages/core-service/src/remote.ts', ROOT), 'utf8')
  const at = code.indexOf('recheckRuntime'); assert.ok(at >= 0)
  const body = code.slice(at, at + 700)
  assert.match(body, /executorId/u)
  assert.match(body, /recheck[^\n]*executorId/u)
})
