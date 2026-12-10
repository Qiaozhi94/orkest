/**
 * T105 / FR-009 / AC-008 — 运行时信息聚合（`ctx.orkestRuntimes`）。
 *
 * 要锁住的是**互相不影响**这条：某个 adapter 不可用时，它自己落 `offline` 并给出可读原因，
 * 另一个 adapter 的状态照常返回。US-005.2 的原话是「该 adapter 状态为离线并给出原因，
 * 不影响另一个 adapter」——所以这个用例必须两个 adapter 同时在册。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { AdapterProbe } from '@qiaozhi/orkest-contracts'

import { RuntimeInfoProvider } from '../src/runtime.ts'
import { descriptor, fakeAdapter, makeRegistry } from './support/registry-harness.ts'

const AT = 1_700_000_000_000

/** 造一个「已注册的 codex + claude-code 两个适配器」的注册表。 */
function twoAdapters(options: {
  codexProbe?: AdapterProbe | (() => Promise<AdapterProbe>)
  claudeProbe?: AdapterProbe | (() => Promise<AdapterProbe>)
  codexRuntimeInfo?: () => Promise<never>
} = {}): { provider: RuntimeInfoProvider; registry: ReturnType<typeof makeRegistry>['registry'] } {
  // 每个适配器一个 id，构造时就给对：注册表按 id 索引，重复 id 会互相覆盖。
  const codex = fakeAdapter({ descriptor: { ...descriptor(), id: 'codex' } })
  const claude = fakeAdapter({
    descriptor: { ...descriptor(), id: 'claude-code', ownerPackage: '@qiaozhi/orkest-executor-claude-code' },
  })
  codex.probe = async () => (typeof options.codexProbe === 'function' ? options.codexProbe() : options.codexProbe ?? onlineProbe('codex'))
  claude.probe = async () => (typeof options.claudeProbe === 'function' ? options.claudeProbe() : options.claudeProbe ?? onlineProbe('claude-code'))
  if (options.codexRuntimeInfo !== undefined) codex.runtimeInfo = options.codexRuntimeInfo
  const { registry } = makeRegistry(codex)
  registry.register(claude)
  return { provider: new RuntimeInfoProvider({ runtimeId: 'local', hostname: 'dev-box', executors: registry, now: () => AT }), registry }
}

function onlineProbe(id: string): AdapterProbe {
  return {
    executorId: id,
    state: 'online',
    capabilities: { steer_followup: true },
    reasons: {},
    observedAt: AT,
  }
}

test('FR-009：local() 返回每个 adapter 一条，机器信息与观测时刻齐全', async () => {
  const { provider } = twoAdapters()
  const info = await provider.local()
  assert.equal(info.runtimeId, 'local')
  assert.equal(info.hostname, 'dev-box')
  assert.equal(info.kind, 'local')
  assert.equal(info.observedAt, AT)
  assert.deepEqual(info.adapters.map(a => a.executorId).sort(), ['claude-code', 'codex'])
  assert.deepEqual(JSON.parse(JSON.stringify(info)), info, '运行时信息必须可序列化')
})

test('FR-009：一个 adapter 离线不影响另一个（US-005.2）', async () => {
  const { provider } = twoAdapters({
    claudeProbe: {
      executorId: 'claude-code',
      state: 'offline',
      offlineReason: 'missing_binary：claude CLI 未找到',
      capabilities: {},
      reasons: {},
      observedAt: AT,
    },
  })
  const info = await provider.local()
  const claude = info.adapters.find(a => a.executorId === 'claude-code')
  const codex = info.adapters.find(a => a.executorId === 'codex')
  assert.equal(claude?.state, 'offline')
  assert.match(claude?.reason ?? '', /missing_binary/u)
  assert.equal(codex?.state, 'online', '另一个 adapter 不受影响')
})

test('FR-009 负例：探测抛错只让该 adapter 离线，不炸整个聚合', async () => {
  const { provider } = twoAdapters({
    codexProbe: () => { throw new Error('unexpected frame 0x1f') },
  })
  const info = await provider.local()
  const codex = info.adapters.find(a => a.executorId === 'codex')
  assert.equal(codex?.state, 'offline')
  assert.match(codex?.reason ?? '', /protocol/u, '未分类异常落 protocol 并保留原文')
  assert.match(codex?.reason ?? '', /unexpected frame 0x1f/u)
  // F033 FR-016：从未探测成功时的非确定性异常是「状态未知」，不是确定性离线。
  assert.equal(codex?.stateUnknown, true)
  assert.equal(info.adapters.find(a => a.executorId === 'claude-code')?.state, 'online')
})

test('FR-009 负例：runtimeInfo 抛错同样只影响该 adapter', async () => {
  // F033 FR-016 口径变更（design §2「E 组」：不再一律记 offline）：探测判在线时，runtimeInfo 的非确定性异常
  // 记「在线 + 目录未知」并带原因；只影响该 adapter 这一条不变。
  const { provider } = twoAdapters({ codexRuntimeInfo: async () => { throw new Error('account query failed') } })
  const info = await provider.local()
  const codex = info.adapters.find(a => a.executorId === 'codex')
  assert.equal(codex?.state, 'online')
  assert.equal(codex?.catalog?.state, 'unknown')
  assert.match(codex?.catalog?.reason ?? '', /account query failed/u)
  assert.equal(info.adapters.find(a => a.executorId === 'claude-code')?.state, 'online')
})

test('FR-009：未注册的执行器 probe() 返回离线探测而不是抛错', async () => {
  const { provider } = twoAdapters()
  const probe = await provider.probe('nope')
  assert.equal(probe.state, 'offline')
  assert.match(probe.offlineReason ?? '', /未注册/u)
  assert.deepEqual(probe.capabilities, {})
})
