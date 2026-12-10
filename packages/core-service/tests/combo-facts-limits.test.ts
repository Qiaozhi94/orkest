/**
 * BUG-20261023001 —— 组合事实带已知能力限制，进协作元信息：运行时信息给了 `userMcpNote` → 用户 MCP 不可用；`steer_followup` 能力位
 * 明确为 false → 运行中不能追加。用户 MCP 一项与通道同口径：在线取本次运行时信息，状态未知时沿用上次已验证的值。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { AdapterRuntimeInfo, ExecutorListing, RuntimeInfo } from '@qiaozhi/orkest-contracts'

import { ComboFactsSource } from '../src/combo-facts.ts'

let adapters: readonly AdapterRuntimeInfo[] = []
let steer: boolean | undefined = true
const source = new ComboFactsSource({
  executors: { list: async (): Promise<readonly ExecutorListing[]> => adapters.map(a => ({ descriptor: { id: a.executorId, ownerPackage: '@x/oc', protocolFamily: 'acp' }, capabilities: { executorId: a.executorId, state: 'online', bits: (steer === undefined ? {} : { steer_followup: steer }) as never, details: [], mismatches: [] }, sealed: false }) as ExecutorListing) },
  runtimes: { local: async (): Promise<RuntimeInfo> => ({ runtimeId: 'local', hostname: 'h', kind: 'local', state: 'online', observedAt: 1, adapters }) },
  displayNames: new Map(), displayNameOf: () => 'OpenCode',
})
const v2: AdapterRuntimeInfo = { executorId: 'opencode', runtimeId: 'local', state: 'online', availableModels: ['m'], catalog: { state: 'verified' }, hostToolChannel: 'text_block', userMcpNote: 'OpenCode 2.x 成员关闭了 Code Mode，用户 MCP 不可用', observedAt: 1 }
const v1: AdapterRuntimeInfo = { executorId: 'opencode', runtimeId: 'local', state: 'online', availableModels: ['m'], catalog: { state: 'verified' }, observedAt: 1 }
const unknown: AdapterRuntimeInfo = { executorId: 'opencode', runtimeId: 'local', state: 'offline', stateUnknown: true, reason: '状态未知：探测超时', observedAt: 1 }
const limits = async () => [...new Set((await source.delivery()).map(c => JSON.stringify(c.limits ?? [])))]

test('BUG-20261023001：2.x（userMcpNote + steer_followup=false）→ 两项限制；1.x（可引导、无说明）→ 不带', async () => {
  adapters = [v2]; steer = false
  await source.probeOnce()
  assert.deepEqual(await limits(), [JSON.stringify(['no_user_mcp', 'no_steer'])])
  adapters = [v1]; steer = true
  await source.probeOnce()
  assert.deepEqual(await limits(), ['[]'])
  assert.equal((await source.delivery()).some(c => Object.hasOwn(c, 'limits')), false, '没有限制时不带该字段')
})

test('BUG-20261023001：状态未知 → 用户 MCP 一项沿用上次已验证的值；能力位没给（undefined）不算「不能追加」', async () => {
  adapters = [v2]; steer = undefined
  await source.probeOnce()
  assert.deepEqual(await limits(), [JSON.stringify(['no_user_mcp'])])
  adapters = [unknown]
  await source.probeOnce()
  assert.deepEqual(await limits(), [JSON.stringify(['no_user_mcp'])])
})
