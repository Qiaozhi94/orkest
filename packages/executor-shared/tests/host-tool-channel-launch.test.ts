/**
 * F040 T031 / FR-011 / AC-015 —— 续用的宿主工具通道以拉起计划为准（做法 C，与检视方 2026-10-20 商定）：
 * 续用路径先 takeover（同实例复活 / 跨实例接管）再渲染提示，所以共享层在拉起时就把会话报出的 `hostToolChannel`
 * 同步记进 `hostToolsOf`——不等可用性事件（它可能晚于渲染）。两条分支各一例，去掉 `router.opened()` 里记通道即红。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { TakeoverOptions } from '@qiaozhi/orkest-contracts'

import { guardTakeoverWithLock } from '../src/startup-claim.ts'
import { createTakeoverRunner } from '../src/takeover-runner.ts'
import { newOwnedSession } from '../src/owned-session.ts'
import type { ExecutorRegistry } from '../src/registry.ts'
import { fakeAdapter, fakePersistence, fakeSession, makeRegistry } from './support/registry-harness.ts'

const REGISTRATION = { specs: [{ name: 'handoff', description: 'x', inputSchema: {} }], onCall: async () => ({ ok: true as const, text: '' }) }
const tick = () => new Promise<void>(resolve => { setTimeout(resolve, 10) })
/** 拉起计划给出文本通道的会话（可用性事件一直不发）。 */
const textSession = () => Object.assign(fakeSession(), { hostToolsDeclared: ['handoff'], hostToolChannel: 'text_block' as const })

test('F040 T031：同实例复活——takeover 返回时 hostToolsOf 已带拉起计划的通道（不等可用性事件）', async () => {
  const sessions = [fakeSession(), textSession()]
  const base = fakeAdapter({ session: sessions[0] })
  let n = 0
  const adapter = { ...base, async open() { return sessions[n++]! } } as unknown as typeof base
  const h = makeRegistry(adapter, fakePersistence())
  h.registry.setHostTools(REGISTRATION)
  await h.registry.start({ executorId: 'codex', workspace: '/w', prompt: 'x', sessionId: 's1' })
  sessions[0]!.emit({ kind: 'status', state: 'running', sessionId: 'cli-1', at: 1, elapsedMs: 0 } as never)
  sessions[0]!.emit({ kind: 'status', state: 'exited', at: 1, elapsedMs: 0 } as never)
  await tick()
  await h.registry.takeover('s1')
  assert.deepEqual(h.registry.hostToolsOf('s1'), { available: ['handoff'], channel: 'text_block' })
})

test('F040 T031：跨实例接管（锁闸 → 接管编排 → openForTakeover）——同样同步记下通道', async () => {
  const adapter = fakeAdapter({ session: textSession() })
  let registry: ExecutorRegistry | undefined
  const runner = guardTakeoverWithLock(createTakeoverRunner({
    record: sessionId => h.store.get(sessionId),
    alreadyTakenOver: () => false,
    open: (record, opts?: TakeoverOptions) => registry!.openForTakeover(record, opts),
    attach: async () => undefined,
  }), () => undefined)
  const h = makeRegistry(adapter, fakePersistence(), {}, { takeover: runner })
  registry = h.registry
  h.registry.setHostTools(REGISTRATION)
  h.store.records.set('s9', newOwnedSession('s9', 'codex', 'local', 1, 'cli-9', '/w'))
  await h.registry.takeover('s9')
  assert.deepEqual(h.registry.hostToolsOf('s9'), { available: ['handoff'], channel: 'text_block' })
})

test('F040 T031：工具通道的会话（不报 hostToolChannel）→ hostToolsOf 不带 channel', async () => {
  const h = makeRegistry(fakeAdapter({ session: Object.assign(fakeSession(), { hostToolsDeclared: ['handoff'] }) }), fakePersistence())
  h.registry.setHostTools(REGISTRATION)
  await h.registry.start({ executorId: 'codex', workspace: '/w', prompt: 'x', sessionId: 's2' })
  assert.deepEqual(h.registry.hostToolsOf('s2'), { available: ['handoff'] })
})

test('F040 T031：start 把请求的 expectedHostToolChannel 原样带给 adapter.open（B 的核对在适配器里做）；不带即不出现该键', async () => {
  const seen: unknown[] = []
  const base = fakeAdapter()
  const adapter = { ...base, async open(input: unknown) { seen.push(input); return fakeSession() } } as unknown as typeof base
  const h = makeRegistry(adapter, fakePersistence())
  await h.registry.start({ executorId: 'codex', workspace: '/w', prompt: 'x', sessionId: 's3', expectedHostToolChannel: 'text_block' })
  await h.registry.start({ executorId: 'codex', workspace: '/w', prompt: 'x', sessionId: 's4' })
  assert.equal((seen[0] as { expectedHostToolChannel?: string }).expectedHostToolChannel, 'text_block')
  assert.equal(Object.hasOwn(seen[1] as object, 'expectedHostToolChannel'), false)
})
