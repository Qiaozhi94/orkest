/**
 * F016 T009（`IR-002`, `FR-012`）——任务头的能力动作：点击切到动作的 viewKey 所在 tab 并带 focus；focus 只对它所属的 tab 生效
 * （切到别的 tab 即清掉），资源视图的定位（F015）同一机制。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { actionOpenOf, focusAfterTab } from '../src/client/views/task/plugin-view-model.ts'

test('动作打开：tab = viewKey 所属的插件 tab，focus 原样带上', () => {
  assert.deepEqual(actionOpenOf({ id: 'evidence.open', title: '验收', iconKey: 'check', viewKey: 'acceptance', capabilityId: 'evidence', focus: { kind: 'claim', claimId: 'clm_1' } }),
    { tab: 'acceptance', focus: { tab: 'acceptance', focus: { kind: 'claim', claimId: 'clm_1' } } })
  assert.equal(actionOpenOf({ id: 'x', title: 'x', iconKey: 'x', viewKey: 'nope', capabilityId: 'x' }), undefined, '未知 viewKey 不导航')
})

test('focus 只对它所属的 tab 生效：切到别的 tab 清掉', () => {
  const f = { tab: 'acceptance' as const, focus: { kind: 'finding' as const, findingId: 'fnd_1' } }
  assert.deepEqual(focusAfterTab(f, 'acceptance'), f)
  assert.equal(focusAfterTab(f, 'resources'), undefined)
  assert.equal(focusAfterTab(f, 'room'), undefined)
})
