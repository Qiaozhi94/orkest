/**
 * F014 T018（spec FR-002；design §2「tab 三态在浏览器侧合成」）——`tabsOf(executors, inventory)`。
 *
 * 目录内：启用且已加载 → 启用；停用 / 失败 / 未加载 → tab 保留、带原因；目录内但插件清单没有且未加载 → 没有 tab。
 * 目录外但已加载 → 启用。插件清单读不到 → 只有已加载的。顺序：概览 → dsh 原生 → 已加载（注册顺序）→ 未加载（目录顺序）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { tabsOf } from '../src/index.ts'
import type { InventoryRow } from '../src/index.ts'

const row = (moduleName: string, enabled: boolean, fiberPhase: InventoryRow['fiberPhase']): InventoryRow => ({ moduleName, enabled, fiberPhase })
const CLAUDE = '@qiaozhi/orkest-executor-claude-code'
const CODEX = '@qiaozhi/orkest-executor-codex'
const ZCODE = '@qiaozhi/orkest-executor-zcode'

const loaded = (...ids: string[]) => ids.map(executorId => ({ executorId, displayName: `名-${executorId}` }))

test('概览与 dsh 原生常驻、在最前；执行器按注册顺序', () => {
  const tabs = tabsOf(loaded('codex', 'claude-code'), [row(CLAUDE, true, 'active'), row(CODEX, true, 'active')])
  assert.deepEqual(tabs.map(t => t.key), ['overview', 'dsh-native', 'codex', 'claude-code'])
  assert.deepEqual(tabs.map(t => t.kind), ['overview', 'native', 'executor', 'executor'])
  assert.equal(tabs[2]?.state, 'enabled')
  assert.equal(tabs[2]?.label, 'Codex')
})

test('F054 UX-001: Codex accounts share the Codex tab regardless of registration order', () => {
  const tabs = tabsOf([
    { executorId: 'codex-gpt-5x', displayName: 'gpt-5x' },
    { executorId: 'codex', displayName: 'gpt-plus' },
    { executorId: 'codex-work', displayName: 'work' },
  ], [row(CODEX, true, 'active')])
  assert.deepEqual(tabs.slice(2), [{ key: 'codex', kind: 'executor', label: 'Codex', state: 'enabled' }])
})

test('一个执行器都没装：只有概览与 dsh 原生', () => {
  assert.deepEqual(tabsOf([], []).map(t => t.key), ['overview', 'dsh-native'])
})

test('未安装的目录项没有 tab', () => {
  assert.deepEqual(tabsOf(loaded('codex'), [row(CODEX, true, 'active')]).map(t => t.key), ['overview', 'dsh-native', 'codex'])
})

test('已安装但停用：tab 保留、带状态与原因（用目录里的显示名），排在已加载之后', () => {
  const tabs = tabsOf(loaded('claude-code'), [row(CLAUDE, true, 'active'), row(CODEX, false, null)])
  assert.deepEqual(tabs.map(t => t.key), ['overview', 'dsh-native', 'claude-code', 'codex'])
  const codex = tabs.find(t => t.key === 'codex')!
  assert.equal(codex.state, 'disabled')
  assert.equal(codex.label, 'Codex')
  assert.equal(codex.reason, 'Codex 执行器已停用——它的执行组合当前不可派工')
})

test('启动失败 / 还在等依赖：tab 保留、原因不同；不写成停用', () => {
  const failed = tabsOf([], [row(ZCODE, true, 'failed')]).find(t => t.key === 'zcode')!
  assert.equal(failed.state, 'failed')
  assert.match(failed.reason ?? '', /zcode 执行器启动失败/u)
  const pending = tabsOf([], [row(ZCODE, true, 'pending')]).find(t => t.key === 'zcode')!
  assert.equal(pending.state, 'unavailable')
  assert.match(pending.reason ?? '', /zcode 执行器还没就绪/u)
})

test('清单说已停用、但还在已加载列表里（切换瞬间）：按清单判停用', () => {
  const codex = tabsOf(loaded('codex'), [row(CODEX, false, 'unloading')]).find(t => t.key === 'codex')!
  assert.equal(codex.state, 'disabled')
})

test('清单说启用、但没加载也不在失败态：不可用（不静默消失）', () => {
  const codex = tabsOf([], [row(CODEX, true, 'active')]).find(t => t.key === 'codex')!
  assert.equal(codex.state, 'unavailable')
})

test('目录外但已加载（替身 / 第三方执行器）：按启用', () => {
  const tabs = tabsOf(loaded('fake'), [])
  assert.equal(tabs.find(t => t.key === 'fake')?.state, 'enabled')
})

test('插件清单读不到：只有已加载的，全部按启用', () => {
  const tabs = tabsOf(loaded('codex'), undefined)
  assert.deepEqual(tabs.map(t => t.key), ['overview', 'dsh-native', 'codex'])
  assert.equal(tabs[2]?.state, 'enabled')
})
