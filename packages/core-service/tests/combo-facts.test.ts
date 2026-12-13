/**
 * F033 T051 / FR-016 / AC-016 —— core-service 的组合事实三态（可用 / 未知 / 不可用）。
 *
 * 口径（design §2「E 组：组合事实」）：
 * - 离线执行器登记「执行器离线 + 原因」，供拒绝文案区分；从未验证过目录的执行器不出组合，但事实里登记「目录未知」；
 * - 按执行器保留最近一次已验证目录：本次目录未知时用它出组合并标 `catalogStale`，组合事实记 `unknown`；
 * - `fresh()` 只看报告了目录状态的执行器；「不报目录」不参与；未知结论不占 30 秒复用时长；
 * - `force` 跳过复用时长；`allowStale` 有已验证结论就立即返回、后台刷新，没有就等一次探测（`waited` 如实报告）；
 * - `probeOnce` 有总上限，超时返回已拿到的部分、其余执行器记未知；晚到的结论照常记入已验证目录。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { AdapterRuntimeInfo, ExecutorListing, RuntimeInfo } from '@qiaozhi/orkest-contracts'

import { ComboFactsSource } from '../src/combo-facts.ts'
import { optionOf } from '../src/combo-facts-catalog.ts'
import { createCoreFacade } from '../src/wiring.ts'
import { coreFixture } from './support/core.ts'
import { FakeExecutors } from './support/fake-executors.ts'
import { fakeScratch } from './support/fake-scratch.ts'

const delay = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

const listing = (id: string, online = true, sealed = false): ExecutorListing => ({
  descriptor: { id, ownerPackage: `@x/${id}`, protocolFamily: 'codex_app_server' },
  capabilities: { executorId: id, state: online ? 'online' : 'offline', bits: { rate_limits: id === 'codex' } as never, details: [], mismatches: [] },
  sealed,
})

const verified = (id: string, models: readonly string[], extra: Partial<AdapterRuntimeInfo> = {}): AdapterRuntimeInfo =>
  ({ executorId: id, runtimeId: 'local', state: 'online', availableModels: models, catalog: { state: 'verified' }, observedAt: 1, ...extra })
const catalogUnknown = (id: string, reason: string): AdapterRuntimeInfo => ({ executorId: id, runtimeId: 'local', state: 'online', catalog: { state: 'unknown', reason }, observedAt: 1 })
const offline = (id: string, reason: string): AdapterRuntimeInfo => ({ executorId: id, runtimeId: 'local', state: 'offline', reason, observedAt: 1 })
const stateUnknown = (id: string, reason: string): AdapterRuntimeInfo => ({ executorId: id, runtimeId: 'local', state: 'offline', stateUnknown: true, reason: `状态未知：${reason}`, observedAt: 1 })
const unreported = (id: string): AdapterRuntimeInfo => ({ executorId: id, runtimeId: 'local', state: 'online', observedAt: 1 })

/** 可编程的探测源：每次 local() 取 `next`（函数可延迟 / 挂起），计数 list / local 调用。 */
class Probes {
  adapters: readonly AdapterRuntimeInfo[] = []
  localDelayMs = 0
  localHang: Promise<void> | undefined
  lists = 0
  locals = 0
  readonly executors = {
    list: async (): Promise<readonly ExecutorListing[]> => {
      this.lists += 1
      return this.adapters.map(a => listing(a.executorId, a.state === 'online' && a.stateUnknown !== true, a.executorId === 'codex'))
    },
  }
  readonly runtimes = {
    local: async (): Promise<RuntimeInfo> => {
      this.locals += 1
      const adapters = this.adapters
      if (this.localHang !== undefined) await this.localHang
      if (this.localDelayMs > 0) await delay(this.localDelayMs)
      return { runtimeId: 'local', hostname: 'h', kind: 'local', state: 'online', observedAt: 1, adapters }
    },
  }
}

function source(probes: Probes, options: { ttlMs?: number; totalTimeoutMs?: number } = {}): ComboFactsSource {
  const names: Record<string, string> = { codex: 'Codex', 'claude-code': 'Claude Code', opencode: 'OpenCode', zcode: 'zcode' }
  return new ComboFactsSource({
    executors: probes.executors, runtimes: probes.runtimes, displayNames: new Map(), displayNameOf: id => names[id] ?? id,
    ...(options.ttlMs === undefined ? {} : { ttlMs: options.ttlMs }),
    ...(options.totalTimeoutMs === undefined ? {} : { totalTimeoutMs: options.totalTimeoutMs }),
  })
}

test('T051：三态——已验证目录出可用组合；离线执行器登记原因；从未验证且目录未知不出组合但登记；不报目录不出组合', async () => {
  const probes = new Probes()
  probes.adapters = [verified('codex', ['gpt-x']), catalogUnknown('claude-code', 'model/list 读取失败'), offline('opencode', 'not_signed_in：未登录'), unreported('zcode')]
  const read = await source(probes).read()
  assert.equal(read.waited, true)
  assert.deepEqual(read.combos.map(c => [c.executorId, c.model, c.availability, c.available]), [['codex', 'gpt-x', 'available', true]])
  const byId = new Map(read.executors.map(e => [e.executorId, e]))
  assert.deepEqual(byId.get('codex'), { executorId: 'codex', state: 'online', catalog: 'verified' })
  assert.equal(byId.get('claude-code')?.state, 'online')
  assert.equal(byId.get('claude-code')?.catalog, 'unknown')
  assert.match(byId.get('claude-code')?.reason ?? '', /model\/list 读取失败/u)
  assert.equal(byId.get('claude-code')?.catalogStale, undefined, '从未验证过：不臆造组合')
  assert.equal(byId.get('opencode')?.state, 'offline')
  assert.match(byId.get('opencode')?.reason ?? '', /not_signed_in/u)
  assert.equal(byId.get('zcode')?.catalog, 'unreported')
})

test('T051：本次目录未知 → 沿用上次已验证目录出组合（catalogStale，availability = unknown + 原因）；verified() 与 @ 清单的区别', async () => {
  const probes = new Probes()
  const s = source(probes, { ttlMs: 0 })
  probes.adapters = [verified('claude-code', ['opus'], { modelEfforts: { opus: { efforts: ['high'] } } })]
  await s.read()
  probes.adapters = [catalogUnknown('claude-code', '模型查询超时（20000ms）')]
  const read = await s.read()
  assert.deepEqual(read.combos.map(c => [c.model, c.effort, c.availability, c.catalogStale, c.available]), [['opus', undefined, 'unknown', true, false], ['opus', 'high', 'unknown', true, false]])
  assert.match(read.combos[0]!.reason ?? '', /目录未刷新.*模型查询超时/u)
  assert.equal(read.executors[0]?.catalogStale, true)
  assert.deepEqual(read.executors[0]?.effortsKnown, ['opus'], '深度表读到过的模型如实登记（缺键按未知）')
  assert.deepEqual(await s.verified({ force: true }), [], '已验证口径（协调载体 / 档次）不认沿用的目录')
  const options = s.options(await s.probeOnce())
  assert.ok(options.length === 2 && options.every(o => o.catalogStale === true), '@ 清单沿用上次已验证目录并标注')
})

test('T051：离线执行器有上次已验证目录 → 组合记不可用（执行器离线 + 原因），不进 @ 清单', async () => {
  const probes = new Probes()
  const s = source(probes, { ttlMs: 0 })
  probes.adapters = [verified('codex', ['gpt-x'])]
  await s.read()
  probes.adapters = [offline('codex', 'missing_binary：codex 找不到')]
  const read = await s.read()
  assert.equal(read.combos.length, 1)
  assert.equal(read.combos[0]?.availability, 'unavailable')
  assert.match(read.combos[0]?.reason ?? '', /执行器离线.*missing_binary/u)
  assert.deepEqual(s.options(await s.probeOnce()), [])
})

test('T051：状态未知（探测超时）→ 有已验证目录则组合记未知并沿用；从未验证则只登记执行器未知', async () => {
  const probes = new Probes()
  const s = source(probes, { ttlMs: 0 })
  probes.adapters = [verified('codex', ['gpt-x'])]
  await s.read()
  probes.adapters = [stateUnknown('codex', '探测超时（20000ms）'), stateUnknown('opencode', '探测超时（20000ms）')]
  const read = await s.read()
  assert.deepEqual(read.combos.map(c => [c.executorId, c.availability, c.catalogStale]), [['codex', 'unknown', true]])
  assert.match(read.combos[0]?.reason ?? '', /状态未知.*探测超时/u)
  assert.deepEqual(read.executors.map(e => [e.executorId, e.state]), [['codex', 'unknown'], ['opencode', 'unknown']])
})

test('T051：「不报目录」的执行器不参与新鲜度——30 秒内第二次调用复用结论，不重探', async () => {
  const probes = new Probes()
  probes.adapters = [verified('codex', ['gpt-x']), unreported('zcode'), offline('opencode', 'not_signed_in：x')]
  const s = source(probes)
  await s.facts()
  const second = await s.read()
  assert.equal(probes.locals, 1)
  assert.equal(second.waited, false)
})

test('T051：未知结论不占复用时长——目录未知时下一次调用重新探测', async () => {
  const probes = new Probes()
  probes.adapters = [verified('codex', ['gpt-x']), catalogUnknown('claude-code', 'x')]
  const s = source(probes)
  await s.facts()
  await s.facts()
  assert.equal(probes.locals, 2)
})

test('T051：force 跳过复用时长强制探测（并发 force 仍合并成一次）', async () => {
  const probes = new Probes()
  probes.adapters = [verified('codex', ['gpt-x'])]
  const s = source(probes)
  await s.facts()
  probes.localDelayMs = 20
  const [a, b] = await Promise.all([s.read({ force: true }), s.read({ force: true })])
  assert.equal(probes.locals, 2)
  assert.equal(a.waited && b.waited, true)
})

test('T051：allowStale——有窗口内已验证结论就立即返回（不等探测）并后台刷新；没有就等一次探测', async () => {
  const probes = new Probes()
  probes.adapters = [verified('codex', ['gpt-x'])]
  const s = source(probes, { ttlMs: 10 })
  const first = await s.read({ allowStale: 60_000 })
  assert.equal(first.waited, true, '从没探测过：等一次')
  await delay(20)
  probes.localDelayMs = 300
  const started = Date.now()
  const quick = await s.read({ allowStale: 60_000 })
  assert.ok(Date.now() - started < 100, '有已验证结论：不等探测')
  assert.equal(quick.waited, false)
  assert.equal(quick.combos[0]?.availability, 'available')
  assert.equal(probes.locals, 2, '过了复用时长：后台刷新一次')
  await delay(320)
})

test('T051：allowStale 只认已验证结论——最近一次带未知时，用窗口内更早的已验证结论；超出窗口则等探测', async () => {
  const probes = new Probes()
  probes.adapters = [verified('codex', ['gpt-x'])]
  const s = source(probes, { ttlMs: 0 })
  await s.read()
  probes.adapters = [catalogUnknown('codex', 'x')]
  await s.read({ force: true })
  const stale = await s.read({ allowStale: 60_000 })
  assert.equal(stale.waited, false)
  assert.equal(stale.combos[0]?.availability, 'available', '窗口内的已验证结论')
  await delay(5)
  const expired = await s.read({ allowStale: 1 })
  assert.equal(expired.waited, true)
  assert.equal(expired.combos[0]?.availability, 'unknown')
})

test('T051：probeOnce 总上限——local() 挂住时在上限内返回，其余执行器记未知；晚到结论记入已验证目录', async () => {
  const probes = new Probes()
  probes.adapters = [verified('codex', ['gpt-x'])]
  let release: (() => void) | undefined
  probes.localHang = new Promise(resolve => { release = resolve })
  const s = source(probes, { ttlMs: 0, totalTimeoutMs: 50 })
  const started = Date.now()
  const read = await s.read()
  assert.ok(Date.now() - started < 300, '在总上限内返回')
  assert.deepEqual(read.executors.map(e => [e.executorId, e.state]), [['codex', 'unknown']])
  assert.match(read.executors[0]?.reason ?? '', /总上限/u)
  assert.deepEqual(read.combos, [], '从未验证过：不臆造组合')
  release?.()
  await delay(10)
  probes.localHang = undefined
  probes.adapters = [catalogUnknown('codex', 'model/list 读取失败')]
  const after = await s.read()
  assert.deepEqual(after.combos.map(c => [c.model, c.availability, c.catalogStale]), [['gpt-x', 'unknown', true]], '晚到的已验证目录被沿用')
})

test('T051：并发读合并成一次探测（list / local 各一次）', async () => {
  const probes = new Probes()
  probes.adapters = [verified('codex', ['gpt-x'])]
  probes.localDelayMs = 20
  const s = source(probes)
  await Promise.all([s.read(), s.facts(), s.verified(), s.read({ force: true })])
  assert.deepEqual([probes.lists, probes.locals], [1, 1])
})

test('T051 装配：combos() 的 @ 清单沿用上次已验证目录并标 catalogStale', async () => {
  const f = await coreFixture()
  const executors = new FakeExecutors()
  let catalogOk = true
  const orig = executors.local.bind(executors)
  executors.local = async () => {
    const r = await orig()
    return { ...r, adapters: r.adapters.map(a => (catalogOk ? { ...a, availableModels: ['m1'], catalog: { state: 'verified' as const } } : { ...a, catalog: { state: 'unknown' as const, reason: '目录读取失败' } })) }
  }
  const core = await createCoreFacade({
    store: f.store, operations: f.operations, executors, runtimes: executors, readSessionEvents: executors.readSessionEvents,
    subscribeChanges: () => () => undefined, fallbackWorkspace: '/repo', scratch: fakeScratch(), now: f.now, comboFactsTtlMs: 0,
  })
  try {
    const before = await core.combos()
    assert.ok(before.length > 0 && before.every(c => c.catalogStale === undefined))
    catalogOk = false
    const after = await core.combos()
    assert.deepEqual(after.map(c => c.comboRef), before.map(c => c.comboRef))
    assert.ok(after.every(c => c.catalogStale === true))
  } finally { core.close(); await f.close() }
})

test('F033-CODE-009：另一个执行器持续未知时，只涉及已验证执行器的判定不等探测（按执行器记已验证时刻）', async () => {
  const probes = new Probes()
  // codex 每次都已验证，claude-code 每次都目录未知：整轮永远不算「已验证」。
  probes.adapters = [verified('codex', ['gpt-x']), catalogUnknown('claude-code', '模型查询失败')]
  const s = source(probes, { ttlMs: 10 })
  await s.read()
  await delay(20)
  probes.localDelayMs = 300
  const started = Date.now()
  const scoped = await s.read({ allowStale: 60_000, executors: ['codex'] })
  assert.ok(Date.now() - started < 100, '只看 codex 的已验证时刻：不等探测')
  assert.equal(scoped.waited, false)
  assert.equal(scoped.combos.find(c => c.executorId === 'codex')?.availability, 'available')
  await delay(320)
  // 涉及持续未知的执行器、或不给范围（整轮口径）→ 照旧等一次探测。
  probes.localDelayMs = 0
  assert.equal((await s.read({ allowStale: 60_000, executors: ['claude-code'] })).waited, true)
  assert.equal((await s.read({ allowStale: 60_000 })).waited, true)
})

test('F033-CODE-020：目录未刷新时沿用上次目录，CLI 默认模型仍标 cliDefault、仍排在最前', async () => {
  const probes = new Probes()
  probes.adapters = [verified('codex', ['gpt-a', 'gpt-b'], { defaultModel: 'gpt-b' })]
  const s = source(probes, { ttlMs: 0 })
  const fresh = await s.read()
  assert.deepEqual(fresh.combos.map(c => [c.model, c.cliDefault === true]), [['gpt-b', true], ['gpt-a', false]])
  probes.adapters = [catalogUnknown('codex', '模型目录读取失败')]
  const stale = await s.read({ force: true })
  assert.deepEqual(stale.combos.map(c => [c.model, c.cliDefault === true, c.availability]), [['gpt-b', true, 'unknown'], ['gpt-a', false, 'unknown']])
})

test('BUG-20261206003：运行时信息的模型显示名 / provider 显示名带到组合上；目录未刷新时沿用', async () => {
  const probes = new Probes()
  probes.adapters = [verified('dsh-native', ['opencode-go/ds', 'deepseek-official/ds'], {
    defaultModel: 'opencode-go/ds',
    modelLabels: { 'opencode-go/ds': 'DeepSeek V4.1 Flash' },
    modelProviders: { 'opencode-go/ds': 'OpenCode Go', 'deepseek-official/ds': 'DeepSeek' },
  })]
  const s = source(probes, { ttlMs: 0 })
  const fresh = await s.read()
  assert.deepEqual(fresh.combos.map(c => [c.model, c.modelLabel, c.providerLabel, c.cliDefault === true]), [
    ['opencode-go/ds', 'DeepSeek V4.1 Flash', 'OpenCode Go', true],
    ['deepseek-official/ds', undefined, 'DeepSeek', false],
  ])
  probes.adapters = [catalogUnknown('dsh-native', '模型目录读取失败')]
  const stale = await s.read({ force: true })
  assert.equal(stale.combos[0]?.modelLabel, 'DeepSeek V4.1 Flash', '沿用上次已验证目录的显示名')
})

test('BUG-20261211006：新建页首份选项直接带已注册的账号名与登录状态', async () => {
  const probes = new Probes()
  const auth = { mode: 'cli_login', state: 'signed_in' } as const
  probes.adapters = [verified('codex', ['gpt-x'], { auth })]
  const list = probes.executors.list
  probes.executors.list = async () => (await list()).map(entry => ({
    ...entry, descriptor: { ...entry.descriptor, displayName: 'gpt-plus' },
  }))
  const result = await source(probes).startOptions()
  assert.deepEqual(result.executors, [{ executorId: 'codex', displayName: 'gpt-plus', state: 'online', auth }])
  assert.equal(result.options[0]?.comboLabel, 'gpt-plus · gpt-x')
  assert.equal(probes.locals, 1)
})

test('BUG-20261206003：startOptions 的组合选项带上 modelLabel / providerLabel（只作展示，comboRef 不变）', async () => {
  const probes = new Probes()
  probes.adapters = [verified('dsh-native', ['opencode-go/ds'], { modelLabels: { 'opencode-go/ds': 'DeepSeek V4.1 Flash' }, modelProviders: { 'opencode-go/ds': 'OpenCode Go' } })]
  const [combo] = (await source(probes, { ttlMs: 0 }).read()).combos
  const option = optionOf(combo!)
  assert.equal(option.modelLabel, 'DeepSeek V4.1 Flash')
  assert.equal(option.providerLabel, 'OpenCode Go')
  assert.equal(option.model, 'opencode-go/ds')
  assert.equal(option.comboRef, combo!.comboRef)
})

test('F033-CODE-019 装配：executors() 把「状态未知」与确定性离线分开（stateUnknown），界面据此不写「离线」', async () => {
  const f = await coreFixture()
  const executors = new FakeExecutors()
  const orig = executors.local.bind(executors)
  executors.local = async () => {
    const r = await orig()
    return { ...r, adapters: r.adapters.map((a, i) => (i === 0 ? { ...a, state: 'offline' as const, stateUnknown: true, reason: '状态未知：探测超时' } : a)) }
  }
  const origList = executors.list.bind(executors)
  executors.list = async () => (await origList()).map((l, i) => (i === 0 ? { ...l, capabilities: { ...l.capabilities, state: 'offline' as const } } : l))
  const core = await createCoreFacade({
    store: f.store, operations: f.operations, executors, runtimes: executors, readSessionEvents: executors.readSessionEvents,
    subscribeChanges: () => () => undefined, fallbackWorkspace: '/repo', scratch: fakeScratch(), now: f.now, comboFactsTtlMs: 0,
  })
  try {
    const [first, ...rest] = await core.executors()
    assert.deepEqual([first?.online, first?.stateUnknown, first?.reason], [false, true, '状态未知：探测超时'])
    assert.ok(rest.every(e => e.stateUnknown === undefined))
  } finally { core.close(); await f.close() }
})

test('F008 D1：模型由 zcode 当前默认决定的组合——ref 用占位模型段，展示名带当前默认模型名；目录未刷新时沿用上次的名字；换默认模型 ref 不变', async () => {
  const probes = new Probes()
  const zinfo = (label: string, efforts: readonly string[]) => verified('zcode', ['default'], { defaultModel: 'default', defaultModelLabel: label, modelEfforts: { default: { efforts, defaultEffort: efforts[0] } } })
  probes.adapters = [zinfo('GLM-5.2', ['max', 'nothink'])]
  const facts = source(probes)
  const first = await facts.read({ force: true })
  assert.deepEqual(first.combos.map(c => [c.comboRef, c.label]), [
    ['zcode//default/', 'zcode · 当前默认模型：GLM-5.2'],
    ['zcode//default/max', 'zcode · 当前默认模型：GLM-5.2 · max'],
    ['zcode//default/nothink', 'zcode · 当前默认模型：GLM-5.2 · nothink'],
  ])
  assert.equal(facts.cliDefaultLabelOf('zcode'), 'GLM-5.2')
  // 用户换默认模型：默认深度变体的 ref 不变（路由偏好仍命中），展示名换成新模型；原来的深度没有了就不再出。
  probes.adapters = [zinfo('GLM-4.7', ['enabled'])]
  const after = await facts.read({ force: true })
  assert.deepEqual(after.combos.map(c => [c.comboRef, c.label]), [['zcode//default/', 'zcode · 当前默认模型：GLM-4.7'], ['zcode//default/enabled', 'zcode · 当前默认模型：GLM-4.7 · enabled']])
  // 本次目录未知：沿用上次已验证目录与名字。
  probes.adapters = [catalogUnknown('zcode', '读取 zcode 模型目录失败')]
  const stale = await facts.read({ force: true })
  assert.equal(stale.combos[0]?.label, 'zcode · 当前默认模型：GLM-4.7')
  assert.equal(stale.combos[0]?.availability, 'unknown')
})
