/**
 * F040 T031 / FR-011 / AC-015 —— 组合事实的宿主工具通道（新建会话的 A 层）：按执行器记住上次已验证的通道，执行器状态未知 /
 * 目录未刷新时沿用（与 F033 FR-016 沿用目录同一口径）；重新验证到工具通道即清掉。重探（`probeOnce`）在复用时长内也立即换成新通道，
 * 交付收到 `incompatible_version` 后据此重探，同一组合下一次 start 拿到新通道。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { AdapterRuntimeInfo, ExecutorListing, RuntimeInfo } from '@qiaozhi/orkest-contracts'

import { ComboFactsSource } from '../src/combo-facts.ts'

let adapters: readonly AdapterRuntimeInfo[] = []
const source = new ComboFactsSource({
  executors: { list: async (): Promise<readonly ExecutorListing[]> => adapters.map(a => ({ descriptor: { id: a.executorId, ownerPackage: '@x/oc', protocolFamily: 'acp' }, capabilities: { executorId: a.executorId, state: a.state === 'online' && a.stateUnknown !== true ? 'online' : 'offline', bits: {} as never, details: [], mismatches: [] }, sealed: false }) as ExecutorListing) },
  runtimes: { local: async (): Promise<RuntimeInfo> => ({ runtimeId: 'local', hostname: 'h', kind: 'local', state: 'online', observedAt: 1, adapters }) },
  displayNames: new Map(), displayNameOf: () => 'OpenCode',
})
const v2: AdapterRuntimeInfo = { executorId: 'opencode', runtimeId: 'local', state: 'online', availableModels: ['m'], catalog: { state: 'verified' }, hostToolChannel: 'text_block', observedAt: 1 }
const v1: AdapterRuntimeInfo = { executorId: 'opencode', runtimeId: 'local', state: 'online', availableModels: ['m'], catalog: { state: 'verified' }, observedAt: 1 }
const unknown: AdapterRuntimeInfo = { executorId: 'opencode', runtimeId: 'local', state: 'offline', stateUnknown: true, reason: '状态未知：探测超时', observedAt: 1 }
const channels = async () => [...new Set((await source.delivery()).map(c => c.hostToolChannel ?? 'tool'))]

test('F040 T031（A）：已验证 2.x → text_block；随后状态未知 → 沿用；重新验证到 1.x → 清掉', async () => {
  adapters = [v2]
  await source.probeOnce()
  assert.deepEqual(await channels(), ['text_block'])
  adapters = [unknown]
  await source.probeOnce()
  assert.deepEqual(await channels(), ['text_block'], '状态未知时沿用上次已验证的通道（不退回工具通道）')
  adapters = [v1]
  await source.probeOnce()
  assert.deepEqual(await channels(), ['tool'])
})

test('F040 T031：复用时长内 delivery() 返回旧结论；probeOnce() 之后立即换成新通道（交付收到 incompatible_version 时据此重探）', async () => {
  adapters = [v1]
  await source.probeOnce()
  adapters = [v2]
  assert.deepEqual(await channels(), ['tool'], '复用时长内不重探')
  await source.probeOnce()
  assert.deepEqual(await channels(), ['text_block'])
})

test('F040-CODE-004：在线但目录读不出、主版本已变（1.x → 2.x）→ 通道取本次运行时信息，不沿用旧目录里的旧值；反向降级同理', async () => {
  const catalogUnknownV2: AdapterRuntimeInfo = { executorId: 'opencode', runtimeId: 'local', state: 'online', catalog: { state: 'unknown', reason: '读目录超时' }, hostToolChannel: 'text_block', observedAt: 1 }
  const catalogUnknownV1: AdapterRuntimeInfo = { executorId: 'opencode', runtimeId: 'local', state: 'online', catalog: { state: 'unknown', reason: '读目录超时' }, observedAt: 1 }
  adapters = [v1]
  await source.probeOnce()
  adapters = [catalogUnknownV2]
  await source.probeOnce()
  assert.deepEqual(await channels(), ['text_block'], '升级后目录读不出：按本次运行时信息')
  adapters = [v2]
  await source.probeOnce()
  adapters = [catalogUnknownV1]
  await source.probeOnce()
  assert.deepEqual(await channels(), ['tool'], '降级后目录读不出：同样按本次运行时信息')
})
