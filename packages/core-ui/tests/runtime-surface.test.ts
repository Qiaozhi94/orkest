/**
 * F014 T021（spec FR-002 / FR-003 / FR-004 / UX-002 / AC-002 / AC-014）：概览与状态形态——计数同源、适配器表行 = tab、「仅协调」不计可用组合、状态未知不写离线、快照库读不出、全部离线 / 无执行器。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { runtimeCountsOf, tabsOf } from '@qiaozhi/orkest-core-domain'
import type { RuntimeExecutorView, RuntimeView } from '@qiaozhi/orkest-core-service/types'

import { adapterRowsOf, comboRowsOf, machineLineOf, noExecutorStateOf, observedNotesOf, snapshotLineOf, snapshotStoreTextOf, statusOf } from '../src/client/views/runtime/runtime-model.ts'

const exec = (id: string, extra: Partial<RuntimeExecutorView> = {}): RuntimeExecutorView => ({
  executorId: id, displayName: id, online: true, capabilities: {}, capabilityReasons: {}, protocolFamily: 'acp', observedAt: 1, capabilityTable: [], combos: [], inflight: [], ...extra,
})
const view = (executors: readonly RuntimeExecutorView[], extra: Partial<RuntimeView> = {}): RuntimeView => ({
  machine: { hostname: 'dev-host', kind: 'local', state: 'online', processCount: 2, recycledCount: 1, snapshotStore: { bytes: 2048, root: '/r' } },
  native: { available: true, routes: [{ comboRef: 'dsh-native/deepseek/chat', label: 'deepseek · chat' }], unlisted: [] }, executors, probing: false, observedAt: 1, ...extra,
})

test('适配器数 = 适配器表行数 = 执行器 tab 数（含 dsh 原生、含停用，不含概览）', () => {
  const v = view([exec('codex')])
  const tabs = tabsOf(v.executors, [{ moduleName: '@qiaozhi/orkest-executor-codex', enabled: true, fiberPhase: 'active' }, { moduleName: '@qiaozhi/orkest-executor-zcode', enabled: false, fiberPhase: null }])
  const rows = adapterRowsOf(v, tabs)
  assert.equal(rows.length, runtimeCountsOf(v, tabs).adapters)
  assert.equal(rows.length, tabs.filter(t => t.kind !== 'overview').length)
  assert.deepEqual(rows.map(r => r.key), ['dsh-native', 'codex', 'zcode'])
  assert.deepEqual(rows.map(r => r.status.text), ['在线', '在线', '已停用'])
  assert.match(rows[2]?.status.why ?? '', /zcode 执行器已停用——它的执行组合当前不可派工/u)
})

test('可用组合 = 组合表可派工行数；dsh 原生标「仅协调」不计；不可派工带原因', () => {
  const combo = (comboRef: string, availability: 'available' | 'unknown' | 'unavailable', reason?: string) => ({ comboRef, label: comboRef, availability, rateLimits: false, executorId: 'codex', ...(reason === undefined ? {} : { reason }) })
  const v = view([exec('codex', { combos: [combo('a', 'available'), combo('b', 'unknown', '目录未刷新'), combo('c', 'unavailable', '执行器离线：未登录（F001 实测）')] })])
  const rows = comboRowsOf(v)
  const tabs = tabsOf(v.executors, undefined)
  assert.equal(rows.filter(r => r.dispatchable).length, runtimeCountsOf(v, tabs).dispatchableCombos)
  assert.equal(rows.filter(r => r.dispatchable).length, 2)
  const native = rows.find(r => r.coordinatorOnly)!
  assert.equal(native.label, 'deepseek · chat')
  assert.equal(native.dispatchable, false)
  assert.equal(native.overridable, false)
  assert.equal(rows.find(r => r.comboRef === 'c')?.reason, '执行器离线：未登录', '原因过滤内部编号')
})

test('状态：在线 / 离线带原因 / 状态未知不写成离线', () => {
  assert.equal(statusOf(exec('x')).text, '在线')
  assert.deepEqual(statusOf(exec('x', { online: false, reason: '未登录' })), { kind: 'offline', text: '离线', why: '未登录' })
  const unknown = statusOf(exec('x', { online: false, stateUnknown: true, reason: '状态未知：探测超时' }))
  assert.equal(unknown.kind, 'unknown')
  assert.equal(unknown.text, '状态未知：探测超时')
})

test('机器读数：进程数与已回收数；快照库 字节 / 统计中 / 读不出（不是 0）', () => {
  assert.match(machineLineOf(view([]), 1), /成员进程 2 · 已回收 1/u)
  assert.equal(snapshotLineOf({ root: '/r' }), '工作区快照占用 读不出 · 位置 /r')
  assert.equal(snapshotStoreTextOf({ bytes: 2048, root: '/r' }), '2.0 KB')
  assert.equal(snapshotStoreTextOf({ root: '/r', measuring: true }), '统计中')
  assert.equal(snapshotStoreTextOf({ root: '/r' }), '读不出')
})

test('一个执行器都没有：适配器表只剩 dsh 原生，不是空白；可用组合 0', () => {
  const v = view([])
  const tabs = tabsOf([], [])
  assert.deepEqual(adapterRowsOf(v, tabs).map(r => r.key), ['dsh-native'])
  assert.equal(runtimeCountsOf(v, tabs).dispatchableCombos, 0)
})

test('旧执行器不报 optional 字段：版本 —、不报错', () => {
  assert.equal(adapterRowsOf(view([exec('codex')]), tabsOf([exec('codex')], undefined))[1]?.version, '—')
})

test('组合表排序：可派工 → 不可派工 → 仅协调', () => {
  const combo = (comboRef: string, availability: 'available' | 'unavailable') => ({ comboRef, label: comboRef, availability, rateLimits: false, executorId: 'codex' })
  const rows = comboRowsOf(view([exec('codex', { combos: [combo('off', 'unavailable'), combo('on', 'available')] })]))
  assert.deepEqual(rows.map(r => r.comboRef), ['on', 'off', 'dsh-native/deepseek/chat'])
})

test('观测窗口：账户级落到适配器行、不再逐组合写；单个组合的写一行', () => {
  const at = Date.parse('2026-11-02T14:20:00')
  const watched = { comboRef: 'a', label: 'A', availability: 'available' as const, rateLimits: true, windows: [{ label: '观测', usedPercent: 100, resetsAt: at }] }
  const plain = { comboRef: 'b', label: 'B', availability: 'available' as const, rateLimits: false }
  assert.deepEqual(observedNotesOf(exec('x', { combos: [watched, plain] })), [{ label: 'A', resetsAt: at }])
  assert.deepEqual(observedNotesOf(exec('x', { combos: [watched], rateLimits: watched.windows })), [])
})

test('没有可派工的执行器：没 tab / 全部离线 / 全部停用都算；有一个在线或状态未知就不算（边界场景、UX-002）', () => {
  const of = (executors: readonly RuntimeExecutorView[], inventory?: Parameters<typeof tabsOf>[1]) => noExecutorStateOf(view(executors), tabsOf(executors, inventory))
  assert.equal(of([]), 'none_installed')
  assert.equal(of([exec('codex', { online: false, reason: '未登录' }), exec('zcode', { online: false, reason: '缺二进制' })]), 'none_available')
  assert.equal(of([], [{ moduleName: '@qiaozhi/orkest-executor-codex', enabled: false, fiberPhase: null }]), 'none_available')
  assert.equal(of([exec('codex', { online: false, reason: '未登录' }), exec('zcode')]), undefined)
  assert.equal(of([exec('codex', { online: false, stateUnknown: true, reason: '探测超时' })]), undefined, '状态未知的组合仍可派工')
})
