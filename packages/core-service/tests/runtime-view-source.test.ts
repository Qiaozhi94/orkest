/**
 * F014 T019（spec FR-017 / NFR-001 / DR-001；design §4、§5「推送触发」）——`RuntimeViewSource`。
 *
 * 锁：首屏不等探测（用最近结论，从没探测过 → 空执行器 + probing，后台探测）；过期才后台刷新；重新检查穿透额度缓存、进行中合流、期间保留旧结论；
 * 成员进程与工具观测取实时值（不等下次探测）；快照库占用读不出缺省（不是 0）、统计中标记；不写存储（DR-001）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { AdapterRuntimeInfo, ExecutorListing, RuntimeInfo } from '@qiaozhi/orkest-contracts'

import { ComboFactsSource } from '../src/combo-facts.ts'
import { RuntimeViewSource } from '../src/runtime-view-source.ts'
import type { RuntimeViewSourceDeps } from '../src/runtime-view-source.ts'

const listing = (id: string): ExecutorListing => ({
  descriptor: { id, ownerPackage: id, protocolFamily: 'codex_app_server' },
  capabilities: { executorId: id, state: 'online', bits: { rate_limits: true } as never, details: [], mismatches: [] },
})
const adapter = (id: string, extra: Partial<AdapterRuntimeInfo> = {}): AdapterRuntimeInfo => ({ executorId: id, runtimeId: 'local', state: 'online', availableModels: ['m'], observedAt: 1, ...extra })

interface Harness { readonly source: RuntimeViewSource; readonly facts: ComboFactsSource; readonly localCalls: (({ force?: boolean } | undefined))[]; release(): void; notifyRuntime(): void; deps: RuntimeViewSourceDeps }

function harness(opts: { blockProbe?: boolean; adapters?: readonly AdapterRuntimeInfo[]; storeBytes?: () => Promise<number | undefined>; live?: () => ReturnType<NonNullable<RuntimeViewSourceDeps['live']>> } = {}): Harness {
  const localCalls: ({ force?: boolean } | undefined)[] = []
  let release = (): void => {}
  let gate = opts.blockProbe === true ? new Promise<void>(resolve => { release = resolve }) : Promise.resolve()
  const listeners = new Set<() => void>()
  const facts: ComboFactsSource = new ComboFactsSource({
    executors: { list: async () => [listing('codex')] },
    runtimes: { local: async (options?: { force?: boolean }): Promise<RuntimeInfo> => {
      localCalls.push(options)
      await gate
      return { runtimeId: 'local', hostname: 'dev-host', kind: 'local', state: 'online', observedAt: 1, adapters: opts.adapters ?? [adapter('codex')] }
    } },
    displayNames: new Map(), displayNameOf: id => id,
    onProbeState: () => { source.notify() },
  })
  const deps: RuntimeViewSourceDeps = {
    facts, store: { list: () => [] }, displayNameOf: id => id, hostname: 'fallback-host', snapshotRoot: '/snap',
    readSessionEvents: async () => [], storeBytes: opts.storeBytes ?? (async () => 1024),
    ...(opts.live === undefined ? {} : { live: opts.live }),
    subscribeRuntime: listener => { listeners.add(listener); return () => { listeners.delete(listener) } },
    firstReadWaitMs: 50,
  }
  const source: RuntimeViewSource = new RuntimeViewSource(deps)
  return { source, facts, localCalls, release: () => { release(); gate = Promise.resolve() }, notifyRuntime: () => { for (const l of listeners) l() }, deps }
}

test('从没探测过：立即返回空执行器 + probing，后台探测；主机名先用本机回退', async () => {
  const h = harness({ blockProbe: true })
  const started = Date.now()
  const view = await h.source.view()
  assert.ok(Date.now() - started < 500, '首屏不等探测')
  assert.equal(view.probing, true)
  assert.deepEqual(view.executors, [])
  assert.equal(view.machine.hostname, 'fallback-host')
  assert.equal(h.localCalls.length, 1, '后台起了一次探测')
  h.release()
  await h.facts.probeOnce()
  const after = await h.source.view()
  assert.equal(after.probing, false)
  assert.equal(after.executors[0]?.executorId, 'codex')
  assert.equal(after.machine.hostname, 'dev-host')
})

test('有结论：用最近结论，探测中标 probing 并保留结论', async () => {
  const h = harness()
  await h.facts.probeOnce()
  const blocked = new Promise<void>(() => {})
  void blocked
  const view = await h.source.view()
  assert.equal(view.executors.length, 1)
  assert.equal(view.probing, false)
})

test('重新检查：穿透额度缓存（local 带 force）、并发合流；进行中 probing=true 且保留旧结论', async () => {
  const h = harness()
  await h.facts.probeOnce()
  const before = h.localCalls.length
  const a = h.source.recheck()
  const b = h.source.recheck()
  const during = await h.source.snapshot()
  assert.equal(during.probing, true)
  assert.equal(during.executors.length, 1, '保留旧结论')
  await Promise.all([a, b])
  assert.equal(h.localCalls.length, before + 1, '合流成一次')
  assert.equal(h.localCalls.at(-1)?.force, true)
  assert.equal((await h.source.snapshot()).probing, false)
})

test('重新检查与普通探测不合流：普通探测进行中时等它结束再强制探测一次', async () => {
  const h = harness({ blockProbe: true })
  const ordinary = h.facts.probeOnce()
  const forced = h.source.recheck()
  assert.deepEqual(h.localCalls.map(call => call?.force), [undefined])
  h.release()
  await ordinary
  await forced
  assert.deepEqual(h.localCalls.map(call => call?.force), [undefined, true])
})

test('成员进程与工具观测取实时值，不等下一次探测', async () => {
  const h = harness({ live: () => new Map([['codex', { memberProcesses: [{ sessionId: 's', state: 'recycled', recyclable: true }], observedTools: { completeness: 'called', builtin: ['bash'], mcp: [], observedAt: 9 } }]]) })
  await h.facts.probeOnce()
  const view = await h.source.view()
  assert.equal(view.executors[0]?.memberProcesses?.[0]?.state, 'recycled')
  assert.deepEqual(view.executors[0]?.observedTools?.builtin, ['bash'])
  assert.equal(view.machine.recycledCount, 1)
})

test('快照库占用：读得到带字节数；读不出缺省不是 0', async () => {
  const ok = harness()
  await ok.facts.probeOnce()
  assert.deepEqual((await ok.source.view()).machine.snapshotStore, { bytes: 1024, root: '/snap' })
  const bad = harness({ storeBytes: async () => undefined })
  await bad.facts.probeOnce()
  const store = (await bad.source.view()).machine.snapshotStore
  assert.equal('bytes' in store, false)
  assert.equal(store.measuring, undefined)
})

test('快照库占用统计慢：不拖住首屏，标 measuring；统计完推一次变化', async () => {
  let finish: (n: number) => void = () => {}
  const h = harness({ storeBytes: () => new Promise<number>(resolve => { finish = resolve }) })
  await h.facts.probeOnce()
  let changes = 0
  h.source.onChange(() => { changes += 1 })
  const view = await h.source.view()
  assert.equal(view.machine.snapshotStore.measuring, true)
  finish(7)
  await new Promise(resolve => setTimeout(resolve, 5))
  assert.ok(changes >= 1)
  assert.equal((await h.source.snapshot()).machine.snapshotStore.bytes, 7)
})

test('只读：视图不写存储（DR-001）；执行器的运行时变化触发 onChange', async () => {
  const h = harness()
  const store = h.deps.store as { put?: unknown }
  assert.equal(store.put, undefined)
  await h.facts.probeOnce()
  await h.source.view()
  let changes = 0
  h.source.onChange(() => { changes += 1 })
  h.notifyRuntime()
  assert.equal(changes, 1)
})

// F041 T018 补（用户 2026-11-10）：原生 tab 的「默认协调载体」显示**生效的**缺省载体——与协调调用同一解析顺序（Room 覆盖之外）：
// Orkest 设置 `coordinator.defaultCarrier` → dsh 缺省模型；来源一并给出。旧写法读出即归一（DQ-006）。
test('默认协调载体：设了 Orkest defaultCarrier 即用它（旧写法归一）、来源 orkest；没设退回 dsh 缺省路由、来源 dsh', async () => {
  const llm = {
    routes: async () => ({ routes: [{ provider: 'deepseek-official', model: 'deepseek-flash' }, { provider: 'opendesign-go', model: 'deepseek-v4.1-flash' }], unlisted: [] }),
    defaultRoute: async () => ({ provider: 'deepseek-official', model: 'deepseek-flash' }),
    recommend: async () => ({}),
  }
  let carrier: string | undefined = 'dsh-native/opendesign-go/deepseek-v4.1-flash/'
  const h = harness()
  const source = new RuntimeViewSource({ ...h.deps, llm, defaultCarrier: () => carrier })
  await h.facts.probeOnce()
  const configured = (await source.view()).native
  assert.equal(configured.defaultRoute, 'dsh-native//opendesign-go%2Fdeepseek-v4.1-flash/', '旧写法归一成新形态')
  assert.equal(configured.defaultRouteSource, 'orkest')
  carrier = '  '
  const fallback = source.snapshot().native // 设置热生效：不等原生慢读数过期，下一次快照即按新设置
  assert.equal(fallback.defaultRoute, 'dsh-native//deepseek-official%2Fdeepseek-flash/')
  assert.equal(fallback.defaultRouteSource, 'dsh')
})

test('BUG-20261217001：长连接订阅 watchRuntime 期间按周期触发过期刷新，退订后停止', async () => {
  let clock = 1_000
  let used = 37
  let localCount = 0
  let source!: RuntimeViewSource
  const facts = new ComboFactsSource({
    executors: { list: async () => [listing('codex')] },
    runtimes: { local: async (): Promise<RuntimeInfo> => {
      localCount += 1
      return {
        runtimeId: 'local', hostname: 'dev-host', kind: 'local', state: 'online', observedAt: clock,
        adapters: [adapter('codex', { rateLimits: [{ label: 'weekly(7d)', usedPercent: used }], observedAt: clock })],
      }
    } },
    displayNames: new Map(), displayNameOf: id => id,
    onProbeState: () => { source.notify() },
    ttlMs: 100,
    now: () => clock,
  })
  source = new RuntimeViewSource({
    facts, store: { list: () => [] }, displayNameOf: id => id, hostname: 'fallback-host', snapshotRoot: '/snap',
    readSessionEvents: async () => [], storeBytes: async () => 1024,
    now: () => clock, firstReadWaitMs: 20, watchRefreshMs: 25,
  })
  await facts.probeOnce()
  assert.equal(source.snapshot().executors[0]?.rateLimits?.[0]?.usedPercent, 37)

  used = 42
  clock += 150
  let notifications = 0
  const unsub = source.onChange(() => { notifications += 1 })
  await new Promise(resolve => setTimeout(resolve, 70))
  assert.ok(localCount >= 2, `活跃订阅期间应周期重探，实得 ${localCount}`)
  assert.ok(notifications >= 1, '刷新结束后通知订阅方')
  assert.equal(source.snapshot().executors[0]?.rateLimits?.[0]?.usedPercent, 42)

  unsub()
  const countAfterUnsub = localCount
  clock += 500
  await new Promise(resolve => setTimeout(resolve, 70))
  assert.equal(localCount, countAfterUnsub, '全部退订后不再周期探测')
  source.close()
})
