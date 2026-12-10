/**
 * F014 T021（spec FR-009 / AC-008）：dsh 原生只作协调载体——组合行标「仅协调」、不可派工、不进可用组合、不可覆盖档次；没有 CLI 字段的文案常量。
 * F041 T018（spec FR-008 / UX-002 / AC-008，design §6）：原生 tab 改两态。上面这组「仅协调」断言原样保留、挂到**不可用**态
 * （成员执行器没加载 / 离线）；另加**可用**态：在线 · dsh 版本、接入方式 dsh ACP（私有 profile）、组合计入可用组合且可改档次、
 * 额度「按量计费」、能力位按探测、保留「同时可作协调载体」说明；不可用态写原因与处理办法。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { runtimeCountsOf, tabsOf } from '@qiaozhi/orkest-core-domain'
import type { RuntimeExecutorView, RuntimeView } from '@qiaozhi/orkest-core-service/types'

import { NATIVE_PAGE_COPY, adapterRowsOf, comboRowsOf, nativeComboRowsOf, noExecutorStateOf } from '../src/client/views/runtime/runtime-model.ts'
import { NATIVE_MEMBER_COPY, defaultCarrierOf, nativePageOf } from '../src/client/views/runtime/native-member-model.ts'

test('组合行：仅协调、不可派工、不可覆盖；未标档次写「未标」；按量 ∞', () => {
  const rows = nativeComboRowsOf({ available: true, routes: [{ comboRef: 'dsh-native/p/m', label: 'p · m' }, { comboRef: 'dsh-native/p/n', label: 'p · n', tier: { value: 'strong', source: 'auto', basis: '协调' } }], unlisted: [] })
  assert.deepEqual(rows.map(r => [r.coordinatorOnly, r.dispatchable, r.overridable]), [[true, false, false], [true, false, false]])
  assert.equal(rows[0]?.tierText, '未评级')
  assert.equal(rows[1]?.tierText, 'strong（自动）')
  assert.equal(rows[0]?.quota?.text, '∞')
})

test('文案写明只作协调载体、去 设置 › 模型 配置；不提 Feature 编号', () => {
  assert.match(NATIVE_PAGE_COPY.role, /只作协调载体、不接成员派工/u)
  assert.match(NATIVE_PAGE_COPY.models, /设置 › 模型/u)
  assert.match(NATIVE_PAGE_COPY.noMembers, /没有成员进程/u)
  for (const text of Object.values(NATIVE_PAGE_COPY)) assert.doesNotMatch(text, /F0\d{2}|R-0\d{2}|ADR/u)
  for (const text of Object.values(NATIVE_MEMBER_COPY)) assert.doesNotMatch(text, /F0\d{2}|R-0\d{2}|ADR/u)
})

// ---- F041：两态 ----

const ROUTE = 'dsh-native//deepseek-official%2Fdeepseek-flash/'
const CARRIER_ONLY = 'dsh-native//leaky%2Fm1/'
const combo = (comboRef: string, model: string, extra: Record<string, unknown> = {}) => ({ comboRef, label: `dsh · ${model.replace('/', ' · ')}`, availability: 'available' as const, executorId: 'dsh-native', model, rateLimits: false, ...extra })
const native = (extra: Partial<RuntimeExecutorView> = {}): RuntimeExecutorView => ({
  executorId: 'dsh-native', displayName: 'dsh', online: true, capabilities: {}, capabilityReasons: {}, protocolFamily: 'dsh_native', observedAt: 1, version: '0.2.1-alpha.1',
  capabilityTable: [{ id: 'stop', value: true, source: 'probed' }, { id: 'steer_followup', value: false, source: 'probed', reason: 'dsh 不支持运行中追加' }],
  combos: [combo(ROUTE, 'deepseek-official/deepseek-flash'), combo(`${ROUTE}high`, 'deepseek-official/deepseek-flash', { effort: 'high' })], inflight: [], ...extra,
})
const view = (executors: readonly RuntimeExecutorView[]): RuntimeView => ({
  machine: { hostname: 'h', kind: 'local', state: 'online', processCount: 0, recycledCount: 0, snapshotStore: { root: '/r' } },
  native: { available: true, routes: [{ comboRef: ROUTE, label: 'deepseek-official · deepseek-flash' }, { comboRef: CARRIER_ONLY, label: 'leaky · m1' }], unlisted: [] }, executors, probing: false, observedAt: 1,
})

test('可用态：在线 · dsh 版本；接入方式 dsh ACP（私有 profile）；组合计入可用组合、可改档次、额度按量计费；成员目录外的载体路由仍标仅协调；保留协调载体说明', () => {
  const v = view([native({ executorNotes: ['跳过 provider leaky：密钥写在配置里'] })])
  const page = nativePageOf(v)
  assert.equal(page.state, 'available')
  if (page.state !== 'available') return
  assert.equal(page.statusText, '在线 · dsh 0.2.1-alpha.1')
  assert.match(NATIVE_MEMBER_COPY.access, /dsh ACP（私有 profile）/u)
  assert.match(NATIVE_MEMBER_COPY.carrier, /同时可作协调载体：协调调用直接用 dsh 模型，不经成员进程/u)
  assert.deepEqual(page.rows.map(r => [r.comboRef, r.dispatchable, r.coordinatorOnly, r.overridable]), [[ROUTE, true, false, true], [`${ROUTE}high`, true, false, true], [CARRIER_ONLY, false, true, false]])
  assert.deepEqual(page.rows.map(r => r.quota?.title), ['按量计费', '按量计费', '按量计费'])
  assert.equal(page.rows[0]?.model, 'deepseek-official · deepseek-flash')
  assert.deepEqual(page.notes, ['跳过 provider leaky：密钥写在配置里'])
  assert.equal(page.capabilities, v.executors[0]!.capabilityTable, '能力位按探测（不是协调用途的静态表）')
  const tabs = tabsOf(v.executors, undefined)
  assert.equal(runtimeCountsOf(v, tabs).dispatchableCombos, page.rows.filter(r => r.dispatchable).length, '计数与原生页可派工行一致（= 派工菜单可选数）')
  const row = adapterRowsOf(v, tabs).find(r => r.key === 'dsh-native')!
  assert.deepEqual([row.status.text, row.version, row.comboCount, row.quota?.title], ['在线', '0.2.1-alpha.1', 2, '按量计费'])
  const overview = comboRowsOf(v)
  assert.deepEqual(overview.filter(r => r.comboRef.startsWith('dsh-native')).map(r => r.coordinatorOnly), [false, false, true], '概览：可派工的原生行不标仅协调')
  assert.equal(noExecutorStateOf(v, tabs), undefined, '只装 Core、原生可用时不写「没有可派工的执行器」')
})

test('不可用态：写原因与处理办法；组合按「仅协调」呈现、不计入；成员执行器没加载也是不可用', () => {
  const offline = view([native({ online: false, reason: 'protocol：dsh 成员拉起前核验不通过：启用行集合多了 mcp-planted', combos: [] })])
  const page = nativePageOf(offline)
  assert.equal(page.state, 'unavailable')
  if (page.state !== 'unavailable') return
  assert.match(page.reason, /启用行集合多了 mcp-planted/u)
  assert.doesNotMatch(page.reason, /^protocol：/u, '原因去掉分类前缀')
  assert.match(page.fix, /重新检查/u)
  assert.ok(page.rows.every(r => r.coordinatorOnly && !r.dispatchable))
  const tabs = tabsOf(offline.executors, undefined)
  assert.equal(runtimeCountsOf(offline, tabs).dispatchableCombos, 0)
  assert.deepEqual(adapterRowsOf(offline, tabs).find(r => r.key === 'dsh-native')?.comboCount, 2, '不可用：适配器表照旧按协调载体行计（仅协调）')
  const absent = nativePageOf(view([]))
  assert.equal(absent.state, 'unavailable')
  assert.match(absent.state === 'unavailable' ? absent.reason : '', /没有加载/u)
  const unconfigured = nativePageOf(view([native({ online: false, reason: 'not_signed_in：私有 profile 列不出任何 provider 的模型：在 dsh 设置里配置 provider 与模型', combos: [] })]))
  assert.match(unconfigured.state === 'unavailable' ? unconfigured.fix : '', /设置 › 模型/u, '列不出 provider：去 设置 › 模型 配置')
})

// F041 T018 补（用户 2026-11-10）：「默认协调载体」显示生效的缺省载体与来源——Orkest 设置的显示名走统一格式（旧写法先归一）、
// 写「来自 Orkest 设置」；没设置时是 dsh 缺省模型、写「dsh 缺省模型」。
test('默认协调载体：来自 Orkest 设置（统一显示名、旧写法归一）/ dsh 缺省模型，各一例', () => {
  const fromOrkest = defaultCarrierOf({ available: true, routes: [], unlisted: [], defaultRoute: 'dsh-native/opendesign-go/deepseek-v4.1-flash/', defaultRouteSource: 'orkest' })
  assert.deepEqual(fromOrkest, { label: 'dsh · opendesign-go · deepseek-v4.1-flash', source: 'orkest', sourceText: '来自 Orkest 设置' })
  const fromDsh = defaultCarrierOf({ available: true, routes: [], unlisted: [], defaultRoute: 'dsh-native//deepseek-official%2Fdeepseek-flash/', defaultRouteSource: 'dsh' })
  assert.deepEqual(fromDsh, { label: 'dsh · deepseek-official · deepseek-flash', source: 'dsh', sourceText: 'dsh 缺省模型' })
  assert.equal(defaultCarrierOf({ available: true, routes: [], unlisted: [] }), undefined, '两处都没有：不显示来源')
})
