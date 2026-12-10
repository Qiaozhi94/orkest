/**
 * F014 T013（spec FR-014 / NFR-003；静默失效 #19）——回收只结束进程，会话的一切照旧。
 *
 * 锁：回收前后，所有权记录（含 cliSessionId 与状态）不变、写句柄不关（persistence.close 不被调用）、agent 不注销、dsh 会话不新建；
 * 之后续派经原地复活续接同一 CLI 会话（按 cliSessionId），全程一个 agent、一个 dsh 会话。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { fakeAdapter, fakePersistence, fakeSession, makeRegistry } from './support/registry-harness.ts'

const tick = () => new Promise<void>(resolve => { setTimeout(resolve, 10) })

test('#19：回收不改所有权记录、不关写句柄、不注销 agent、不新建会话；续派续接同一 CLI 会话', async () => {
  const sessions = [fakeSession(), fakeSession()]
  for (const s of sessions) Object.assign(s, { recycle: async () => { s.emit({ kind: 'status', state: 'exited', at: 2, elapsedMs: 0 } as never); await tick() } })
  const base = fakeAdapter({ session: sessions[0] })
  const opened: { resumeSessionId?: string }[] = []
  const adapter = { ...base, async open(input: { resumeSessionId?: string }) { opened.push(input); return sessions[opened.length - 1] } } as unknown as typeof base
  const persistence = fakePersistence()
  const { registry, store, registered, unregisters, created } = makeRegistry(adapter, persistence)
  await registry.start({ executorId: 'codex', workspace: '/tmp/ws', prompt: 'x', sessionId: 's1' })
  sessions[0]!.emit({ kind: 'status', state: 'running', sessionId: 'cli-1', at: 1, elapsedMs: 0 } as never)
  sessions[0]!.emit({ kind: 'status', state: 'idle', at: 1, elapsedMs: 0 } as never)
  await tick()
  const recordBefore = JSON.stringify(store.records.get('s1'))
  const closesBefore = persistence.closes

  assert.equal(await registry.recycleSession('s1'), 'recycled')
  assert.equal(JSON.stringify(store.records.get('s1')), recordBefore, '所有权记录不变（不置 released、cliSessionId 仍在）')
  assert.equal(persistence.closes, closesBefore, '写句柄不关')
  assert.equal(unregisters(), 0, 'agent 不注销')

  await registry.continue({ sessionId: 's1', prompt: '回收后续派' })
  assert.equal(opened[1]?.resumeSessionId, 'cli-1', '续接同一 CLI 会话')
  assert.deepEqual(sessions[1]!.prompts, ['回收后续派'])
  assert.deepEqual([registered.length, unregisters(), created.length], [1, 0, 1], '全程一个 agent、一个 dsh 会话')
})
