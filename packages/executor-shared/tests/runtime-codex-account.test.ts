/** F054 T004 / AC-002：同注册代的认证与目录可先于额度交付。 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { AdapterRuntimeInfo, ExecutorListing } from '@qiaozhi/orkest-contracts'

import { RuntimeInfoProvider } from '../src/runtime.ts'
import { descriptor, fakeAdapter, makeRegistry } from './support/registry-harness.ts'

const EXECUTOR = 'codex-gpt-5x'

function basis(): AdapterRuntimeInfo {
  const observedAt = Date.now()
  return {
    executorId: 'codex', runtimeId: 'local', state: 'online', observedAt,
    codexAccount: { state: 'ready', observedAt },
    catalog: { state: 'verified' }, availableModels: ['test-model'], rateLimitsNote: '额度查询中',
  }
}

function pending<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

test('F054 T004：共享截止先到时，已交付的目录和认证保留，额度注明超时', async () => {
  const extra = fakeAdapter({ descriptor: descriptor({ id: EXECUTOR, displayName: 'gpt-5x' }) })
  const { registry } = makeRegistry(extra)
  const provider = new RuntimeInfoProvider({ runtimeId: 'local', executors: registry, probeTimeoutMs: 35 })
  const quota = pending<AdapterRuntimeInfo>()
  const snapshot = basis()
  extra.runtimeInfo = async (_probe, publish?: (info: AdapterRuntimeInfo) => void) => {
    publish?.(snapshot)
    return quota.promise
  }
  const published: Array<[AdapterRuntimeInfo, ExecutorListing]> = []
  try {
    const read = await provider.local({ onAdapter: (info, listing) => { published.push([info, listing]) } })
    const info = read.adapters.find(a => a.executorId === EXECUTOR)
    assert.equal(info?.codexAccount?.state, 'ready')
    assert.deepEqual(info?.availableModels, ['test-model'])
    assert.match(info?.rateLimitsNote ?? '', /超时/u)
    assert.ok(published.some(([entry, listing]) => entry.executorId === EXECUTOR && listing.descriptor.id === EXECUTOR && listing.descriptor.displayName === 'gpt-5x'))
  } finally {
    quota.resolve(snapshot)
  }
})

test('F054 T004：旧适配器在换代后即使发布，也不能向该批调用方交付认证', async () => {
  const { registry } = makeRegistry()
  const extra = fakeAdapter({ descriptor: descriptor({ id: EXECUTOR }) })
  const unregister = registry.register(extra)
  const provider = new RuntimeInfoProvider({ runtimeId: 'local', executors: registry, probeTimeoutMs: 1000 })
  const entered = pending<void>()
  const release = pending<void>()
  const published: AdapterRuntimeInfo[] = []
  extra.runtimeInfo = async (_probe, publish?: (info: AdapterRuntimeInfo) => void) => {
    entered.resolve()
    await release.promise
    const snapshot = basis()
    publish?.(snapshot)
    return snapshot
  }
  const inFlight = provider.local({ executorIds: [EXECUTOR], onAdapter: info => { published.push(info) } })
  await entered.promise
  unregister()
  registry.register(fakeAdapter({ descriptor: descriptor({ id: EXECUTOR }) }))
  release.resolve()
  const [observed] = (await inFlight).adapters
  assert.equal(observed?.stateUnknown, true)
  assert.equal(observed?.codexAccount?.state === 'ready', false)
  assert.ok(published.every(info => info.codexAccount?.state !== 'ready'))
})
