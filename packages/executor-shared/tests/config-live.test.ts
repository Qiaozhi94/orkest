/**
 * F013 T008（`FR-005`、`IR-003`、`AC-005`；design §1 / §3 / §5；文档检视 F013-DOC-013 / 024）—— 执行器共享层的配置可在设置里改、改了现读。
 *
 * - `Config` 是 Schemastery 声明：`idleRecycleMinutes`、`probeTimeoutMs` 为 volatile（dsh 只写 volatile 字段），缺省同现状；
 *   `runtimeId`、`takeoverOnBoot` 非 volatile（不在设置里显示）；
 * - 现读的消费方：探测注册表（`AdapterRegistry`）、运行时信息（`RuntimeInfoProvider`，含运行时页显示的空闲回收分钟数）、空闲回收器；
 * - 空闲回收按现状：阈值改成 0 时扫描直接返回、不清计时；改回正数后已累计的照算；
 * - 适配器的 `effectiveConfig` 可以是 getter，运行时视图每次现取。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { capabilityBits } from '@qiaozhi/orkest-contracts'
import type { AdapterProbe, AdapterRuntimeInfo, EffectiveConfigItem, ExecutorDescriptor } from '@qiaozhi/orkest-contracts'

import { AdapterRegistry } from '../src/adapter-registry.ts'
import { Config, idleRecycleMinutesOf, probeTimeoutOf } from '../src/config.ts'
import { IdleRecycler } from '../src/idle-recycler.ts'
import { RuntimeInfoProvider } from '../src/runtime.ts'
import type { ExecutorAdapter, ExecutorSession } from '../src/types.ts'

const delay = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

test('Config：idleRecycleMinutes / probeTimeoutMs 为 volatile，缺省同现状（15 分钟 / 20 秒），坏值当场被拒', () => {
  const empty = Config({})
  assert.equal(idleRecycleMinutesOf(empty), 15)
  assert.equal(probeTimeoutOf(empty), 20_000)
  const set = Config({ idleRecycleMinutes: 5, probeTimeoutMs: 3000 } as never)
  assert.equal(typeof (set.idleRecycleMinutes as { get?: unknown }).get, 'function', 'volatile：可 .get()')
  assert.equal(typeof (set.probeTimeoutMs as { get?: unknown }).get, 'function')
  assert.equal(idleRecycleMinutesOf(set), 5)
  assert.equal(probeTimeoutOf(set), 3000)
  assert.equal(idleRecycleMinutesOf(Config({ idleRecycleMinutes: 0 } as never)), 0, '0 = 关闭回收')
  assert.throws(() => Config({ idleRecycleMinutes: -1 } as never))
  assert.throws(() => Config({ probeTimeoutMs: 0 } as never))
  assert.throws(() => Config({ idleRecycleMinutes: 'x' } as never))
  // 旧的普通数值（未经 schema 的测试与调用方）照样读得出
  assert.equal(idleRecycleMinutesOf({ idleRecycleMinutes: 7 } as never), 7)
})

class SlowAdapter implements ExecutorAdapter {
  readonly descriptor: ExecutorDescriptor = { id: 'claude-code', ownerPackage: '@qiaozhi/orkest-executor-claude-code', protocolFamily: 'claude_stream_json', capabilities: capabilityBits({ resume: true }) }
  readonly ms: number
  constructor(ms: number) { this.ms = ms }
  async probe(): Promise<AdapterProbe> {
    await delay(this.ms)
    return { executorId: 'claude-code', state: 'online', capabilities: {}, reasons: {}, observedAt: Date.now() }
  }
  async runtimeInfo(probe: AdapterProbe): Promise<AdapterRuntimeInfo> {
    return { executorId: 'claude-code', runtimeId: 'local', state: probe.state, availableModels: [], catalog: { state: 'verified' }, observedAt: probe.observedAt }
  }
  open(): Promise<ExecutorSession> { return Promise.reject(new Error('不开会话')) }
}

test('探测超时现读：改了之后下一次探测按新值，超时原因写新值', async () => {
  let timeout = 5000
  const registry = new AdapterRegistry(() => undefined, { probeTimeoutMs: () => timeout })
  registry.register(new SlowAdapter(80))
  await registry.ensureProbed('claude-code')
  assert.equal(registry.lastProbe('claude-code')?.state, 'online', '上限 5 秒：探测完成')
  timeout = 20
  const bounded = await registry.probeBounded('claude-code', { force: true })
  assert.equal(bounded?.kind, 'unknown')
  assert.match((bounded as { reason?: string } | undefined)?.reason ?? '', /探测超时（20ms）/u, '按新上限放弃等待')
  await delay(100)
})

test('运行时信息现读空闲回收分钟数与 effectiveConfig（运行时页显示随设置更新）', () => {
  let minutes = 15
  let path = '/usr/bin/claude'
  const adapter = Object.assign(new SlowAdapter(1), { effectiveConfig: (): readonly EffectiveConfigItem[] => [{ label: 'CLI 路径', value: path }] })
  const provider = new RuntimeInfoProvider({ runtimeId: 'local', executors: { adapterIds: () => ['claude-code'], adapter: () => adapter, probeBounded: async () => undefined as never }, idleRecycleMinutes: () => minutes })
  assert.equal(provider.live().get('claude-code')?.idleRecycleMinutes, 15)
  assert.deepEqual(provider.live().get('claude-code')?.effectiveConfig, [{ label: 'CLI 路径', value: '/usr/bin/claude' }])
  minutes = 5
  path = '/opt/claude'
  assert.equal(provider.live().get('claude-code')?.idleRecycleMinutes, 5)
  assert.deepEqual(provider.live().get('claude-code')?.effectiveConfig, [{ label: 'CLI 路径', value: '/opt/claude' }])
})

test('空闲回收阈值现读：改小后已累计的照算；改成 0 停止回收且不清计时；改回正数后接着算', async () => {
  let now = 0
  let threshold = 15
  const recycled: string[] = []
  let alive = true
  const recycler = new IdleRecycler({
    sessionIds: () => (alive ? ['s1'] : []),
    member: () => ({ alive, idle: true, hasPending: false, resume: true, recyclable: true, executorId: 'claude-code' }),
    recycle: async id => { recycled.push(id); alive = false; return 'recycled' },
    now: () => now,
    thresholdMinutes: () => threshold,
  })
  await recycler.scan() // 开始计时（t=0）
  now = 4 * 60_000
  await recycler.scan()
  assert.deepEqual(recycled, [], '15 分钟阈值下 4 分钟不回收')
  threshold = 0
  now = 6 * 60_000
  await recycler.scan()
  assert.deepEqual(recycled, [], '阈值 0：不回收')
  threshold = 5
  now = 7 * 60_000
  await recycler.scan()
  assert.deepEqual(recycled, ['s1'], '改回 5 分钟：从最初的空闲起点算已 7 分钟，回收')
})
