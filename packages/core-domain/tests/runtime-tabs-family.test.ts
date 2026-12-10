/**
 * F050 验收轨（Phase 0，按 spec / design §8 立红灯）。
 * 验收轨补充假设（实现轨照此实现）：
 * 1. tabsOf 沿用现有入参，全部 agy 家族合并 key=agy，标签恒为家族名 agy。
 * 2. 未装无 tab；停用/加载失败仍只有一个 tab，状态沿用 disabled/failed。
 * 被测模块仅在用例内动态加载；转绿只移除 todo，不改断言。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { load, PKG } from '../../../tests/support/f050-harness.ts'


const loaded = (...ids: string[]) => ids.map(executorId => ({ executorId, displayName: executorId }))
test('AC-004：两个账号与 codex 同时在册，只有一个 agy tab', async () => {
  const { tabsOf } = await load<typeof import('../src/index.ts')>('packages/core-domain/src/index.ts', ['tabsOf'])
  const tabs = tabsOf(loaded('agy', 'agy-work', 'codex'), [{ moduleName: PKG, enabled: true, fiberPhase: 'active' }])
  assert.deepEqual(tabs.map(t => t.key), ['overview', 'dsh-native', 'agy', 'codex'])
  assert.equal(tabs.find(t => t.key === 'agy')?.label, 'agy')
})
test('AC-004：只有额外账号已加载也归入 agy，非家族邻近前缀不合并', async () => {
  const { tabsOf } = await load<typeof import('../src/index.ts')>('packages/core-domain/src/index.ts', ['tabsOf'])
  assert.deepEqual(tabsOf(loaded('agy-work'), undefined).map(t => t.key), ['overview', 'dsh-native', 'agy'])
  assert.deepEqual(tabsOf(loaded('agyx'), undefined).map(t => t.key), ['overview', 'dsh-native', 'agyx'])
})
for (const [enabled, phase, state] of [[false, null, 'disabled'], [true, 'failed', 'failed']] as const) test(`AC-004：插件 ${state} 保留单一 tab，不显示额外账号 tab`, async () => {
  const { tabsOf } = await load<typeof import('../src/index.ts')>('packages/core-domain/src/index.ts', ['tabsOf'])
  const tabs = tabsOf(loaded('agy', 'agy-work'), [{ moduleName: PKG, enabled, fiberPhase: phase }])
  const agy = tabs.filter(t => t.key === 'agy'); assert.equal(agy.length, 1)
  assert.equal(agy[0]?.state, state)
  assert.equal(tabs.some(t => t.key === 'agy-work'), false)
  assert.match(agy[0]?.reason ?? '', state === 'disabled' ? /已停用/u : /失败/u)
})
test('AC-004：仅插件清单从已安装变未安装，无已加载账号时 tab 消失', async () => {
  const { tabsOf } = await load<typeof import('../src/index.ts')>('packages/core-domain/src/index.ts', ['tabsOf'])
  assert.ok(tabsOf([], [{ moduleName: PKG, enabled: false, fiberPhase: null }]).some(t => t.key === 'agy'))
  assert.equal(tabsOf([], []).some(t => t.key === 'agy'), false)
})
