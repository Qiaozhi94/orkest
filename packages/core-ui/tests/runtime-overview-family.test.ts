/**
 * F050 验收轨（Phase 0，按 spec / design §8 立红灯）。
 * 验收轨补充假设（实现轨照此实现）：
 * 1. adapterRowsOf / noExecutorStateOf 沿用现有签名，agy 行聚合整个家族；status.text 为账号汇总。
 * 2. 全部在线写在线；组合数求和，adapters 计数等于非 overview tab 数；未知账号仍可派工。
 * 被测模块仅在用例内动态加载；转绿只移除 todo，不改断言。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { load, exec, view } from '../../../tests/support/f050-harness.ts'


async function api() {
  const ui = await load<typeof import('../src/client/views/runtime/runtime-model.ts')>('packages/core-ui/src/client/views/runtime/runtime-model.ts', ['adapterRowsOf', 'noExecutorStateOf'])
  const domain = await load<typeof import('../../core-domain/src/index.ts')>('packages/core-domain/src/index.ts', ['tabsOf', 'runtimeCountsOf'])
  return { ...ui, ...domain }
}
test('AC-004：两个账号概览仅一行，状态为 2 个账号 · 1 在线 · 1 未登录', async () => {
  const m = await api()
  const v = view([exec('agy'), exec('agy-work', { online: false, reason: 'not_signed_in：未登录' })])
  const tabs = m.tabsOf(v.executors, undefined); const rows = m.adapterRowsOf(v, tabs)
  assert.equal(rows.filter(r => r.key === 'agy').length, 1)
  assert.equal(rows.find(r => r.key === 'agy')?.status.text, '2 个账号 · 1 在线 · 1 未登录')
  assert.equal(rows.some(r => r.key === 'agy-work'), false)
  assert.equal(rows.length, m.runtimeCountsOf(v, tabs).adapters)
  assert.equal(rows.length, tabs.filter(t => t.kind !== 'overview').length)
})
test('AC-004：全部在线、组合数求和、版本取在线账号', async () => {
  const m = await api()
  const combo = (executorId: string, comboRef: string) => ({ executorId, comboRef, label: comboRef, availability: 'available' as const, rateLimits: false })
  const v = view([exec('agy', { combos: [combo('agy', 'a')], version: '1.5.14' } as never), exec('agy-work', { combos: [combo('agy-work', 'b'), combo('agy-work', 'c')], version: '1.5.14' } as never)])
  const rows = m.adapterRowsOf(v, m.tabsOf(v.executors, undefined)); const agy = rows.find(r => r.key === 'agy')
  assert.ok(agy); assert.equal(agy.status.text, '在线'); assert.equal(agy.comboCount, 3); assert.equal(agy.version, '1.5.14')
})
for (const extra of [{ online: true }, { online: false, stateUnknown: true }] as const) test(`AC-004：缺省离线，仅额外账号 ${JSON.stringify(extra)} 时无错误空态`, async () => {
  const m = await api()
  const off = exec('agy', { online: false, reason: '未登录' })
  const unavailable = view([off, exec('agy-work', { online: false, reason: '未登录' })])
  assert.equal(m.noExecutorStateOf(unavailable, m.tabsOf(unavailable.executors, undefined)), 'none_available')
  const available = view([off, exec('agy-work', extra)])
  assert.equal(m.noExecutorStateOf(available, m.tabsOf(available.executors, undefined)), undefined)
})
