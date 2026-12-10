/**
 * F033 T049 / FR-016 / AC-016 —— 运行时信息的目录状态：「目录已验证」「目录未知」「不报目录」三者区分；
 * 深度表只在该模型的键存在时才算读到（缺键按未知，不据以拒绝）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { catalogStateOf, effortsKnownFor } from '../src/index.ts'
import type { AdapterRuntimeInfo } from '../src/index.ts'

const base: AdapterRuntimeInfo = { executorId: 'codex', runtimeId: 'local', state: 'online', observedAt: 1 }

test('T049：显式 catalog 优先——verified / unknown 带原因原样读出', () => {
  assert.deepEqual(catalogStateOf({ ...base, availableModels: ['m'], catalog: { state: 'verified' } }), { state: 'verified' })
  assert.deepEqual(catalogStateOf({ ...base, catalog: { state: 'unknown', reason: 'model/list 读取失败' } }), { state: 'unknown', reason: 'model/list 读取失败' })
  assert.deepEqual(catalogStateOf({ ...base, availableModels: ['m'], catalog: { state: 'unknown', reason: 'x' } }), { state: 'unknown', reason: 'x' }, '显式 unknown 不被模型清单顶成 verified')
})

test('T049：缺省时兼容推断——有 availableModels 即 verified；两者都没有 = 不报目录（不是目录未知）', () => {
  assert.deepEqual(catalogStateOf({ ...base, availableModels: ['m'] }), { state: 'verified' })
  assert.deepEqual(catalogStateOf(base), { state: 'unreported' })
})

test('T049：离线执行器不谈目录（unreported），离线原因另由 state / reason 表达', () => {
  assert.deepEqual(catalogStateOf({ ...base, state: 'offline', reason: 'missing_binary：x' }), { state: 'unreported' })
})

test('T049：深度表缺键按未知——只有该模型的键存在才算读到', () => {
  const info: AdapterRuntimeInfo = { ...base, availableModels: ['a', 'b'], modelEfforts: { a: { efforts: ['low', 'high'] } } }
  assert.equal(effortsKnownFor(info, 'a'), true)
  assert.equal(effortsKnownFor(info, 'b'), false)
  assert.equal(effortsKnownFor({ ...base, availableModels: ['a'] }, 'a'), false)
})

test('T049：catalog 可序列化往返（契约只追加 optional 字段）', () => {
  const info: AdapterRuntimeInfo = { ...base, catalog: { state: 'unknown', reason: '探测超时' } }
  assert.deepEqual(JSON.parse(JSON.stringify(info)), info)
})
