/**
 * F008 FR-007 / AC-003 / F008-DOC-031 —— 显式接管的能力闸：
 * `registry.takeover` 第一步查会话所属执行器的生效能力位 `resume`，为 false 即抛 `unsupported`·`resume`——
 * 不调跨实例接管入口（不拉起进程、不登记 agent），**本实例内进程已退出（`alive === false`）时也不复活**（闸在 #19 复活分支之前）。
 * `resume` 为 true 时照旧：复活分支与跨实例接管都不受影响。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { ExecutorServiceError, capabilityBits } from '@qiaozhi/orkest-contracts'

import { descriptor, fakeAdapter, fakePersistence, fakeSession, makeRegistry } from './support/registry-harness.ts'

const tick = () => new Promise<void>(resolve => { setTimeout(resolve, 10) })
/** zcode 形态：resume 为 false（其余位与能力闸无关）。 */
const NO_RESUME = descriptor({ id: 'zcode', ownerPackage: '@qiaozhi/orkest-executor-zcode', protocolFamily: 'zcode_app_server', capabilities: capabilityBits({ stream_events: true, approvals: true }) })

function isResumeRejection(error: unknown): boolean {
  return error instanceof ExecutorServiceError && error.code === 'unsupported' && (error.details as { capability?: string; executorId?: string }).capability === 'resume' && (error.details as { executorId?: string }).executorId === 'zcode'
}

function openCounting(base: ReturnType<typeof fakeAdapter>) {
  const id = base.descriptor.id
  const sessions = [fakeSession(id), fakeSession(id)]
  const opened: unknown[] = []
  const adapter = { ...base, async open(input: unknown) { opened.push(input); return sessions[opened.length - 1] ?? fakeSession(id) } }
  return { adapter: adapter as unknown as typeof base, sessions, opened }
}

test('resume 为 false：本实例内进程已退出（alive === false）时续派的接管被拒，不复活、不拉起进程', async () => {
  const { adapter, sessions, opened } = openCounting(fakeAdapter({ descriptor: NO_RESUME }))
  const { registry, registered, unregisters } = makeRegistry(adapter, fakePersistence())
  await registry.start({ executorId: 'zcode', workspace: '/tmp/ws', prompt: '跑一轮', sessionId: 's1' })
  sessions[0]!.emit({ kind: 'status', state: 'running', sessionId: 'sess_1', at: 1, elapsedMs: 0 } as never)
  sessions[0]!.emit({ kind: 'status', state: 'exited', at: 1, elapsedMs: 0 } as never)
  await tick()
  assert.equal(await registry.sessionAlive('s1'), false)
  await assert.rejects(registry.takeover('s1'), isResumeRejection)
  assert.equal(opened.length, 1, '只有首次 start 拉起过进程：能力闸在复活之前')
  assert.deepEqual([registered.length, unregisters()], [1, 0], '不重新登记 agent，也不释放（#19）')
})

test('resume 为 false：跨实例（会话不在本实例，只有所有权记录）接管被拒，不调跨实例接管入口', async () => {
  let calls = 0
  const { registry, store } = makeRegistry(fakeAdapter({ descriptor: NO_RESUME }), fakePersistence(), {}, { takeover: async () => { calls += 1 } })
  store.records.set('s9', { sessionId: 's9', executorId: 'zcode', runtimeId: 'local', cliSessionId: 'sess_9', state: 'claimed', schemaVersion: 1, createdAt: 1, lastObservedAt: 1 })
  await assert.rejects(registry.takeover('s9'), isResumeRejection)
  assert.equal(calls, 0)
})

test('resume 为 true：复活分支与跨实例接管照旧（能力闸不挡）', async () => {
  const { adapter, sessions, opened } = openCounting(fakeAdapter())
  const { registry } = makeRegistry(adapter, fakePersistence())
  await registry.start({ executorId: 'codex', workspace: '/tmp/ws', prompt: 'x', sessionId: 's1' })
  sessions[0]!.emit({ kind: 'status', state: 'running', sessionId: 'cli-1', at: 1, elapsedMs: 0 } as never)
  sessions[0]!.emit({ kind: 'status', state: 'exited', at: 1, elapsedMs: 0 } as never)
  await tick()
  await registry.takeover('s1')
  assert.equal(opened.length, 2, '复活拉起新进程')

  let calls = 0
  const other = makeRegistry(fakeAdapter(), fakePersistence(), {}, { takeover: async () => { calls += 1 } })
  other.store.records.set('s2', { sessionId: 's2', executorId: 'codex', runtimeId: 'local', cliSessionId: 'c2', state: 'claimed', schemaVersion: 1, createdAt: 1, lastObservedAt: 1 })
  await other.registry.takeover('s2')
  assert.equal(calls, 1)
})

test('会话无记录 / 执行器未注册：能力闸不判，交给后续接管给出各自的拒绝', async () => {
  let calls = 0
  const { registry, store } = makeRegistry(fakeAdapter({ descriptor: NO_RESUME }), fakePersistence(), {}, { takeover: async () => { calls += 1 } })
  await registry.takeover('nobody')
  store.records.set('s3', { sessionId: 's3', executorId: 'uninstalled', runtimeId: 'local', state: 'claimed', schemaVersion: 1, createdAt: 1, lastObservedAt: 1 })
  await registry.takeover('s3')
  assert.equal(calls, 2)
})
