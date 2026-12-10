/**
 * F014 T019（spec FR-017）：强制探测穿透执行器侧缓存——不并入在途的普通探测，并把 `force` 交给适配器；随后的普通请求并入这一次；运行时信息的 `local({force})` 同路。
 * 实时事实（成员进程、工具观测）不探测；状态迁移通知订阅者。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { capabilityBits } from '@qiaozhi/orkest-contracts'
import type { AdapterProbe } from '@qiaozhi/orkest-contracts'

import { AdapterRegistry } from '../src/adapter-registry.ts'
import { RuntimeInfoProvider } from '../src/runtime.ts'
import type { ExecutorAdapter } from '../src/types.ts'

function stubAdapter(calls: ({ force?: boolean } | undefined)[], gates: Promise<void>[] = []): ExecutorAdapter {
  return {
    descriptor: { id: 'x', ownerPackage: 'x', protocolFamily: 'codex_app_server', capabilities: capabilityBits() },
    async probe(options?: { force?: boolean }) {
      calls.push(options)
      await gates.shift()
      return { executorId: 'x', state: 'online', capabilities: {}, reasons: {}, observedAt: calls.length } satisfies AdapterProbe
    },
    async runtimeInfo() { return { executorId: 'x', runtimeId: 'local', state: 'online', observedAt: 1 } },
  } as unknown as ExecutorAdapter
}

test('普通探测进行中：强制探测等它结束再开一次并带 force；其后的普通请求并入强制那次', async () => {
  const calls: ({ force?: boolean } | undefined)[] = []
  let release = (): void => {}
  const registry = new AdapterRegistry()
  registry.register(stubAdapter(calls, [new Promise<void>(resolve => { release = resolve })])) // 注册即起一次普通探测，卡住
  const forced = registry.probeBounded('x', { force: true })
  const joined = registry.probeBounded('x')
  await new Promise(resolve => setTimeout(resolve, 1))
  assert.deepEqual(calls, [undefined], '强制探测在排队')
  release()
  const [a, b] = await Promise.all([forced, joined])
  assert.deepEqual(calls, [undefined, { force: true }])
  assert.equal(a?.kind === 'settled' ? a.probe.observedAt : -1, 2)
  assert.equal(b?.kind === 'settled' ? b.probe.observedAt : -1, 2, '普通请求并入强制那次')
})

test('RuntimeInfoProvider.local({force}) 把 force 传到探测；不带 force 不传', async () => {
  const calls: ({ force?: boolean } | undefined)[] = []
  const registry = new AdapterRegistry()
  registry.register(stubAdapter(calls))
  await registry.probeBounded('x')
  const provider = new RuntimeInfoProvider({ runtimeId: 'local', executors: { adapterIds: () => ['x'], adapter: id => registry.adapter(id), probeBounded: (id, o) => registry.probeBounded(id, o) } })
  await provider.local()
  assert.equal(calls.at(-1), undefined)
  await provider.local({ force: true })
  assert.deepEqual(calls.at(-1), { force: true })
})

test('live() 不探测；notifyChanged 通知订阅者；退订后不再通知', async () => {
  const calls: unknown[] = []
  const provider = new RuntimeInfoProvider({
    runtimeId: 'local',
    executors: { adapterIds: () => ['x'], adapter: () => undefined, probeBounded: async () => { calls.push(1); return undefined } },
    memberProcesses: () => [{ sessionId: 's', state: 'idle', recyclable: true }],
  })
  assert.equal(provider.live().get('x')?.memberProcesses?.[0]?.sessionId, 's')
  assert.equal(calls.length, 0)
  let n = 0
  const off = provider.subscribe(() => { n += 1 })
  provider.notifyChanged()
  off()
  provider.notifyChanged()
  assert.equal(n, 1)
})
