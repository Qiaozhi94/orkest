/**
 * F009 T007 / FR-010 / AC-006 — 插件能力 availability 判定（design §4 判定表 13 行 + 两条页面内规则）。
 *
 * 每行一例 + 行序优先级；三个反例钉住 Round 2 DOC-024：`DISPOSED` 且登记已撤销不得判 `available`、import 在途判
 * `transitioning` 而非 `load_failed`、未知 fiber 状态走兜底 `blocked`——**只有第 12 行给出 `available`**。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { PLUGIN_CAPABILITY_CONTRACT_VERSION } from '@qiaozhi/orkest-contracts'
import type { KnownPluginCapability, PluginCapabilityDescriptor } from '@qiaozhi/orkest-contracts'

import { applyPageRules, pluginCapabilityAvailabilityOf } from '../src/index.ts'
import type { HostEntryFact, PluginRegistrationFact } from '../src/index.ts'

const NOW = '2026-09-26T08:00:00.000Z'
const EVIDENCE: KnownPluginCapability = { id: 'evidence', package: '@qiaozhi/orkest-evidence', viewKey: 'acceptance', tab: '验收', installHint: '验收视图由 Evidence 提供，当前未安装' }

const entry = (over: Partial<HostEntryFact> = {}): HostEntryFact => ({
  name: '@qiaozhi/orkest-evidence', disabled: false, initInFlight: false, fiberState: 'active', missingInject: [], ...over,
})
const descriptor = (over: Partial<PluginCapabilityDescriptor> = {}): PluginCapabilityDescriptor => ({
  id: 'evidence', version: '0.1.0', owner_package: '@qiaozhi/orkest-evidence', contract_version: PLUGIN_CAPABILITY_CONTRACT_VERSION,
  contributions: [
    { name: 'acceptance-view', kind: 'task.view', required: true },
    { name: 'acceptance-facet', kind: 'task.facet', required: true },
    { name: 'outline', kind: 'task.view', required: false },
  ],
  ...over,
})
const registered = (over: Partial<PluginRegistrationFact> = {}): PluginRegistrationFact => ({ descriptor: descriptor(), failures: new Map(), ...over })

const judge = (entries: readonly HostEntryFact[], reg?: PluginRegistrationFact) => pluginCapabilityAvailabilityOf(EVIDENCE, entries, reg, NOW)
const pick = (a: { state: string; reason_code?: string; detail?: string }) => [a.state, a.reason_code, a.detail]

test('第 1 行：没有精确匹配的条目 → absent(not_installed)；带子路径的条目不参与匹配', () => {
  assert.deepEqual(pick(judge([])), ['absent', 'not_installed', undefined])
  assert.deepEqual(pick(judge([entry({ name: '@qiaozhi/orkest-evidence/client' })])), ['absent', 'not_installed', undefined])
})

test('第 2 行：精确匹配多于一条 → blocked(duplicate_entry)，不猜取其中一条', () => {
  assert.deepEqual(pick(judge([entry(), entry()], registered())), ['blocked', 'duplicate_entry', undefined])
})

test('第 3 行：条目停用 → blocked(disabled)（停用条目不建 fiber，先于「无 fiber」判定）', () => {
  assert.deepEqual(pick(judge([entry({ disabled: true, fiberState: undefined })])), ['blocked', 'disabled', undefined])
})

test('第 4 行（反例）：启用、没有 fiber、import 在途 → blocked(transitioning)，不是 load_failed', () => {
  assert.deepEqual(pick(judge([entry({ fiberState: undefined, initInFlight: true })])), ['blocked', 'transitioning', undefined])
})

test('第 4 行（F009-CODE-022）：没有 fiber、上游正在 dispose（update 重启插件的间隙）→ blocked(transitioning)，不是 load_failed', () => {
  assert.deepEqual(pick(judge([entry({ fiberState: undefined, disposing: true })], registered())), ['blocked', 'transitioning', undefined])
})

test('第 5 行：启用、没有 fiber、没有在途任务（import 失败）→ failed(load_failed)，可与「无条目」区分', () => {
  assert.deepEqual(pick(judge([entry({ fiberState: undefined })])), ['failed', 'load_failed', undefined])
})

test('第 6 行：fiber FAILED → failed(load_failed)', () => {
  assert.deepEqual(pick(judge([entry({ fiberState: 'failed' })], registered())), ['failed', 'load_failed', undefined])
})

test('第 7 行：fiber PENDING → blocked(waiting_dependency)，detail 列出缺失的服务名', () => {
  assert.deepEqual(pick(judge([entry({ fiberState: 'pending', missingInject: ['orkestCoreStorage', 'orkestCapabilities'] })])), ['blocked', 'waiting_dependency', 'orkestCoreStorage, orkestCapabilities'])
})

test('第 8 行（反例）：LOADING / UNLOADING / DISPOSED → blocked(transitioning)；DISPOSED 即使留着旧登记也不判 available', () => {
  for (const s of ['loading', 'unloading', 'disposed'] as const) {
    assert.deepEqual(pick(judge([entry({ fiberState: s })], registered())), ['blocked', 'transitioning', undefined], s)
  }
})

test('第 9 行：ACTIVE 且未登记 → blocked(not_registered)', () => {
  assert.deepEqual(pick(judge([entry()])), ['blocked', 'not_registered', undefined])
})

test('第 10 行：契约版本不符 → incompatible(contract_mismatch)，detail 给期望与实际', () => {
  const a = judge([entry()], registered({ descriptor: descriptor({ contract_version: PLUGIN_CAPABILITY_CONTRACT_VERSION + 1 }) }))
  assert.deepEqual(pick(a), ['incompatible', 'contract_mismatch', `需要契约 v${PLUGIN_CAPABILITY_CONTRACT_VERSION}，插件为 v${PLUGIN_CAPABILITY_CONTRACT_VERSION + 1}`])
})

test('第 11 行：必需贡献报告失败 → blocked(required_contribution_failed)，detail 给贡献名与原因；优先于可选失败', () => {
  const a = judge([entry()], registered({ failures: new Map([['acceptance-facet', '注册被拒'], ['outline', '渲染器缺失']]) }))
  assert.deepEqual(pick(a), ['blocked', 'required_contribution_failed', 'acceptance-facet（注册被拒）'])
})

test('第 12 行：可选贡献失败 → degraded(optional_contribution_failed)；全部正常 → available（唯一给出 available 的一行）', () => {
  assert.deepEqual(pick(judge([entry()], registered({ failures: new Map([['outline', '渲染器缺失']]) }))), ['degraded', 'optional_contribution_failed', 'outline（渲染器缺失）'])
  assert.deepEqual(pick(judge([entry()], registered())), ['available', undefined, undefined])
})

test('未声明的贡献名上报的失败不参与判定', () => {
  assert.deepEqual(pick(judge([entry()], registered({ failures: new Map([['no-such', 'x']]) }))), ['available', undefined, undefined])
})

test('第 13 行（反例）：未知 fiber 状态 → 兜底 blocked(transitioning)，不给 available', () => {
  assert.deepEqual(pick(judge([entry({ fiberState: 'unknown' })], registered())), ['blocked', 'transitioning', undefined])
})

test('observed_at 与 capability_id 原样带出', () => {
  const a = judge([entry()], registered())
  assert.deepEqual([a.capability_id, a.observed_at], ['evidence', NOW])
})

test('页面规则：available / degraded 但 slot 里没有 viewKey → blocked(view_missing)；渲染崩溃 → failed(render_failed) 且优先', () => {
  const ok = judge([entry()], registered())
  const deg = judge([entry()], registered({ failures: new Map([['outline', 'x']]) }))
  assert.deepEqual(pick(applyPageRules(ok, { viewRegistered: false })), ['blocked', 'view_missing', undefined])
  assert.deepEqual(pick(applyPageRules(deg, { viewRegistered: false })), ['blocked', 'view_missing', undefined])
  assert.deepEqual(pick(applyPageRules(ok, { viewRegistered: true, renderError: 'TypeError: x' })), ['failed', 'render_failed', 'TypeError: x'])
  assert.deepEqual(pick(applyPageRules(ok, { viewRegistered: true })), ['available', undefined, undefined])
  // 其余状态页面规则不改写（absent 不会因为 slot 缺 key 变成 blocked）
  assert.deepEqual(pick(applyPageRules(judge([]), { viewRegistered: false })), ['absent', 'not_installed', undefined])
})
