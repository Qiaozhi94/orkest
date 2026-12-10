/**
 * F033 T050 / FR-016 / AC-016 —— 注册表的探测上限与在途合并。
 *
 * 夹具按真实适配器的结构造（而不是一个立即返回的桩）：
 * - {@link SnapshotAdapter} 仿 claude-code / opencode：慢操作都在 `probe()` 里（版本 / 登录 / 模型查询），
 *   `runtimeInfo()` 读 `probe()` 留下的快照，没有快照时自己再跑一遍慢刷新；
 * - {@link CodexLikeAdapter} 仿 codex：`probe()` 只做本地检测（快），账户 / 额度 / 模型目录都在 `runtimeInfo()` 里（慢）。
 *
 * 断言口径（design §2「E 组：注册表上限与合并」）：同一执行器同时只有一次在途 `probe()`，一轮探测每个执行器只探一次；
 * 等待有上限，超时只放弃本次等待、记未知、不重开；晚到的结论更新注册表的最近结论、不改已返回的结果；
 * `runtimeInfo` 的非确定性异常 / 超时在探测判在线时记 `online` + 目录未知。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { capabilityBits, ExecutorServiceError } from '@qiaozhi/orkest-contracts'
import type { AdapterProbe, AdapterRuntimeInfo, ExecutorDescriptor } from '@qiaozhi/orkest-contracts'

import { AdapterRegistry } from '../src/adapter-registry.ts'
import { RuntimeInfoProvider } from '../src/runtime.ts'
import type { ExecutorAdapter, ExecutorSession } from '../src/types.ts'

const TIMEOUT = 60
const SLOW = 400

const delay = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

function descriptorOf(id: string): ExecutorDescriptor {
  return { id, ownerPackage: `@qiaozhi/orkest-executor-${id}`, protocolFamily: 'claude_stream_json', capabilities: capabilityBits({ resume: true, stop: true }) }
}

const onlineProbe = (id: string): AdapterProbe => ({ executorId: id, state: 'online', capabilities: { stop: true }, reasons: {}, observedAt: Date.now() })

/** 仿 claude-code / opencode：慢在 `probe()`，`runtimeInfo()` 读快照。 */
class SnapshotAdapter implements ExecutorAdapter {
  readonly descriptor: ExecutorDescriptor
  probeMs: number
  probeError: unknown
  offlineReason: string | undefined
  probeCalls = 0
  refreshCalls = 0
  #snapshot: { readonly probe: AdapterProbe; readonly models: readonly string[] } | undefined

  constructor(id: string, probeMs = 5) {
    this.descriptor = descriptorOf(id)
    this.probeMs = probeMs
  }

  async probe(): Promise<AdapterProbe> {
    this.probeCalls += 1
    const snapshot = await this.#refresh()
    return snapshot.probe
  }

  async runtimeInfo(probe: AdapterProbe): Promise<AdapterRuntimeInfo> {
    void probe
    const snapshot = this.#snapshot ?? (await this.#refresh())
    return { executorId: this.descriptor.id, runtimeId: 'local', state: snapshot.probe.state, availableModels: snapshot.models, catalog: { state: 'verified' }, observedAt: snapshot.probe.observedAt }
  }

  async #refresh(): Promise<{ readonly probe: AdapterProbe; readonly models: readonly string[] }> {
    this.refreshCalls += 1
    const error = this.probeError
    const offline = this.offlineReason
    await delay(this.probeMs)
    if (error !== undefined) throw error
    const probe: AdapterProbe = offline === undefined ? onlineProbe(this.descriptor.id) : { executorId: this.descriptor.id, state: 'offline', offlineReason: offline, capabilities: {}, reasons: {}, observedAt: Date.now() }
    const snapshot = { probe, models: [`${this.descriptor.id}-model`] }
    this.#snapshot = snapshot
    return snapshot
  }

  open(): Promise<ExecutorSession> {
    return Promise.reject(new Error('探测夹具不开会话'))
  }
}

/** 仿 codex：`probe()` 只做本地检测（快），账户 / 额度 / 目录查询都在 `runtimeInfo()` 里（慢）。 */
class CodexLikeAdapter implements ExecutorAdapter {
  readonly descriptor = descriptorOf('codex')
  infoMs = 5
  infoError: unknown
  probeCalls = 0
  infoCalls = 0

  async probe(): Promise<AdapterProbe> {
    this.probeCalls += 1
    await delay(2)
    return onlineProbe('codex')
  }

  async runtimeInfo(probe: AdapterProbe): Promise<AdapterRuntimeInfo> {
    this.infoCalls += 1
    const error = this.infoError
    await delay(this.infoMs)
    if (error !== undefined) throw error
    return { executorId: 'codex', runtimeId: 'local', state: probe.state, availableModels: ['gpt-x'], catalog: { state: 'verified' }, observedAt: probe.observedAt }
  }

  open(): Promise<ExecutorSession> {
    return Promise.reject(new Error('探测夹具不开会话'))
  }
}

/** 注册表 + 运行时信息提供者（与生产同一份 AdapterRegistry；注册时的首次探测先等完，免得干扰计数）。 */
async function setup(...adapters: ExecutorAdapter[]): Promise<{ registry: AdapterRegistry; provider: RuntimeInfoProvider; logs: string[] }> {
  const logs: string[] = []
  const registry = new AdapterRegistry(message => { logs.push(message) }, { probeTimeoutMs: TIMEOUT })
  for (const adapter of adapters) registry.register(adapter)
  await Promise.all(adapters.map(a => registry.ensureProbed(a.descriptor.id)))
  const executors = { adapterIds: () => registry.ids(), adapter: (id: string) => registry.adapter(id), probeBounded: (id: string) => registry.probeBounded(id) }
  return { registry, provider: new RuntimeInfoProvider({ runtimeId: 'local', hostname: 'dev-box', executors, probeTimeoutMs: TIMEOUT }), logs }
}

const infoOf = (adapters: readonly AdapterRuntimeInfo[], id: string): AdapterRuntimeInfo | undefined => adapters.find(a => a.executorId === id)

test('T050：一轮探测（list + local 并发）每个执行器只 probe() 一次', async () => {
  const claude = new SnapshotAdapter('claude-code', 20)
  const opencode = new SnapshotAdapter('opencode', 30)
  const { registry, provider } = await setup(claude, opencode)
  const before = [claude.probeCalls, opencode.probeCalls]
  const [listings, runtime] = await Promise.all([registry.list(), provider.local()])
  assert.deepEqual([claude.probeCalls - before[0]!, opencode.probeCalls - before[1]!], [1, 1], '同一执行器的并发请求合并到同一次在途 probe()')
  assert.equal(listings.length, 2)
  assert.ok(runtime.adapters.every(a => a.state === 'online' && a.catalog?.state === 'verified'))
})

test('T050：单个执行器 probe() 超时不拖住其它执行器；从未探测过 → 状态未知（不是确定性离线）', async () => {
  const slow = new SnapshotAdapter('claude-code', SLOW)
  const fast = new SnapshotAdapter('opencode', 5)
  const logs: string[] = []
  const registry = new AdapterRegistry(message => { logs.push(message) }, { probeTimeoutMs: TIMEOUT })
  registry.register(slow)
  registry.register(fast)
  const provider = new RuntimeInfoProvider({ runtimeId: 'local', executors: { adapterIds: () => registry.ids(), adapter: id => registry.adapter(id), probeBounded: id => registry.probeBounded(id) }, probeTimeoutMs: TIMEOUT })
  const started = Date.now()
  const runtime = await provider.local()
  const elapsed = Date.now() - started
  assert.ok(elapsed < SLOW - 100, `等待在上限内返回（${String(elapsed)}ms）`)
  const slowInfo = infoOf(runtime.adapters, 'claude-code')
  assert.equal(slowInfo?.stateUnknown, true, `超时记未知：${JSON.stringify(slowInfo)}`)
  assert.match(slowInfo?.reason ?? '', /状态未知.*探测超时/u)
  assert.equal(infoOf(runtime.adapters, 'opencode')?.state, 'online', '其它执行器照常')
  assert.equal(infoOf(runtime.adapters, 'opencode')?.stateUnknown, undefined)
  await delay(SLOW)
})

test('T050：超时不重开——在途探测未完成时后到的请求合并上去，不叠加新的 probe()', async () => {
  const slow = new SnapshotAdapter('claude-code', 5)
  const { registry, provider } = await setup(slow)
  slow.probeMs = SLOW
  const calls = slow.probeCalls
  await provider.local()
  await registry.list()
  await provider.local()
  assert.equal(slow.probeCalls - calls, 1, '三次请求、两次超时，只有一次在途 probe()')
  await delay(SLOW)
})

test('T050：上次结论为在线、本次超时 → 在线 + 目录未知（原因「探测超时」）；列表沿用上次能力位', async () => {
  const adapter = new SnapshotAdapter('claude-code', 5)
  const { registry, provider } = await setup(adapter)
  adapter.probeMs = SLOW
  const [listings, runtime] = await Promise.all([registry.list(), provider.local()])
  const info = infoOf(runtime.adapters, 'claude-code')
  assert.equal(info?.state, 'online')
  assert.equal(info?.stateUnknown, undefined)
  assert.equal(info?.catalog?.state, 'unknown')
  assert.match(info?.catalog?.reason ?? '', /探测超时/u)
  assert.equal(listings[0]?.capabilities.state, 'online', '超时不把上次在线的能力位改成离线')
  await delay(SLOW)
})

test('T050：晚到的结论更新注册表的最近结论，但不改变已返回的结果', async () => {
  const adapter = new SnapshotAdapter('claude-code', 5)
  adapter.offlineReason = 'not_signed_in：未登录'
  const { registry, provider } = await setup(adapter)
  assert.equal(registry.capability('claude-code', 'stop') !== undefined, true)
  const offlineBefore = (await registry.list())[0]?.capabilities.state
  assert.equal(offlineBefore, 'offline')
  adapter.offlineReason = undefined
  adapter.probeMs = 150
  const runtime = await provider.local()
  const returned = structuredClone(runtime)
  assert.equal(infoOf(runtime.adapters, 'claude-code')?.stateUnknown, true)
  await delay(250)
  assert.deepEqual(runtime, returned, '已返回的结果不被晚到结论改写')
  assert.equal(registry.lastProbe('claude-code')?.state, 'online', '晚到的在线结论记入注册表')
  assert.equal(adapter.probeCalls, 3, '查看最近结论不触发探测（注册 + list + 超时的那一次）')
})

test('T050：probe() 抛出非确定性异常 → 记未知（带原因），不当作离线', async () => {
  const adapter = new SnapshotAdapter('claude-code', 5)
  const { provider } = await setup(adapter)
  adapter.probeError = new Error('unexpected frame 0x1f')
  const info = infoOf((await provider.local()).adapters, 'claude-code')
  assert.equal(info?.state, 'online', '上次在线：保持在线')
  assert.equal(info?.catalog?.state, 'unknown')
  assert.match(info?.catalog?.reason ?? '', /unexpected frame 0x1f/u)

  const fresh = new SnapshotAdapter('opencode', 5)
  fresh.probeError = new Error('boom')
  const registry = new AdapterRegistry(undefined, { probeTimeoutMs: TIMEOUT })
  registry.register(fresh)
  const p2 = new RuntimeInfoProvider({ runtimeId: 'local', executors: { adapterIds: () => registry.ids(), adapter: id => registry.adapter(id), probeBounded: id => registry.probeBounded(id) }, probeTimeoutMs: TIMEOUT })
  const unknown = infoOf((await p2.local()).adapters, 'opencode')
  assert.equal(unknown?.stateUnknown, true, '从未探测成功：状态未知')
  assert.match(unknown?.reason ?? '', /boom/u)
})

test('T050：probe() 给出的 offline（缺二进制 / 未登录）照旧是确定性离线', async () => {
  const adapter = new SnapshotAdapter('claude-code', 5)
  adapter.offlineReason = 'missing_binary：claude CLI 未找到'
  const { provider } = await setup(adapter)
  const info = infoOf((await provider.local()).adapters, 'claude-code')
  assert.equal(info?.state, 'offline')
  assert.equal(info?.stateUnknown, undefined)
  assert.match(info?.reason ?? '', /missing_binary/u)
})

test('T050：runtimeInfo() 超时（codex 结构：慢在账户 / 目录查询）→ 在线 + 目录未知，在上限内返回', async () => {
  const codex = new CodexLikeAdapter()
  const { provider } = await setup(codex)
  codex.infoMs = SLOW
  const started = Date.now()
  const info = infoOf((await provider.local()).adapters, 'codex')
  assert.ok(Date.now() - started < SLOW - 100)
  assert.equal(info?.state, 'online')
  assert.equal(info?.catalog?.state, 'unknown')
  assert.match(info?.catalog?.reason ?? '', /超时/u)
  await delay(SLOW)
})

test('T050：runtimeInfo() 非确定性异常 → 在线 + 目录未知；确定性失败（未登录）→ 离线', async () => {
  const codex = new CodexLikeAdapter()
  const { provider } = await setup(codex)
  codex.infoError = new Error('account query failed')
  const unknown = infoOf((await provider.local()).adapters, 'codex')
  assert.equal(unknown?.state, 'online')
  assert.equal(unknown?.catalog?.state, 'unknown')
  assert.match(unknown?.catalog?.reason ?? '', /account query failed/u)

  codex.infoError = new ExecutorServiceError({ code: 'not_signed_in', message: 'codex 未登录' })
  const offline = infoOf((await provider.local()).adapters, 'codex')
  assert.equal(offline?.state, 'offline')
  assert.match(offline?.reason ?? '', /not_signed_in/u)
})

test('T050：runtimeInfo() 同一执行器在途合并——并发 local() 只查一次；超时后再来的请求也合并，不叠加查询进程', async () => {
  const codex = new CodexLikeAdapter()
  const { provider } = await setup(codex)
  codex.infoMs = 30
  await Promise.all([provider.local(), provider.local()])
  assert.equal(codex.infoCalls, 1)
  codex.infoMs = SLOW
  await provider.local()
  await provider.local()
  assert.equal(codex.infoCalls, 2, '第一次超时后仍在途：第二次请求合并上去')
  await delay(SLOW)
})

test('T050：晚到的 runtimeInfo 结论（含已验证目录）被下一次请求取用，不重新查询', async () => {
  const codex = new CodexLikeAdapter()
  const { provider } = await setup(codex)
  codex.infoMs = 150
  const first = infoOf((await provider.local()).adapters, 'codex')
  assert.equal(first?.catalog?.state, 'unknown')
  await delay(200)
  const calls = codex.infoCalls
  const second = infoOf((await provider.local()).adapters, 'codex')
  assert.equal(codex.infoCalls, calls, '晚到结论直接取用，不再起一次查询')
  assert.equal(second?.catalog?.state, 'verified')
  assert.deepEqual(second?.availableModels, ['gpt-x'])
})
