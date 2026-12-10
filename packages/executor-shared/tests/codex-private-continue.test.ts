/** F054 T008 / AC-004：续派前核验私有账号，保留原会话所有权。 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'

import { ExecutorServiceError } from '@qiaozhi/orkest-contracts'

import type { ExecutorAgent } from '../src/agent.ts'
import { newOwnedSession, ownedSessionRecordSchema } from '../src/owned-session.ts'
import type { AdapterOpenInput } from '../src/types.ts'
import { descriptor, fakeAdapter, fakePersistence, fakeSession, makeRegistry } from './support/registry-harness.ts'

const EXECUTOR = 'codex-work'
const SESSION = 'codex-work-room'
const THREAD = 'work-thread'
const REASON = 'Codex 工作账号已退出登录'
const START = { executorId: EXECUTOR, sessionId: SESSION, workspace: '/repo', prompt: '初始轮' }

function accountRejected(): ExecutorServiceError {
  return new ExecutorServiceError({ code: 'not_ready', message: REASON, details: { kind: 'codex_account_unavailable', executorId: EXECUTOR, reason: REASON } })
}

function structuredDenial(error: unknown): boolean {
  assert.ok(error instanceof ExecutorServiceError)
  assert.equal(error.code, 'not_ready')
  assert.equal((error.details as { kind?: unknown } | undefined)?.kind, 'codex_account_unavailable')
  return true
}

async function setup() {
  const first = Object.assign(fakeSession(EXECUTOR), { checkCodexAccount: async (): Promise<'ready' | 'restart'> => 'ready' })
  const adapter = fakeAdapter({ descriptor: descriptor({ id: EXECUTOR }), session: first })
  const harness = makeRegistry(adapter, fakePersistence())
  await harness.registry.start(START)
  first.emit({ kind: 'status', state: 'running', sessionId: THREAD, at: 1, elapsedMs: 0 })
  first.emit({ kind: 'status', state: 'idle', at: 2, elapsedMs: 0 })
  await until(() => harness.registry.idleFacts(SESSION)?.idle === true && harness.store.records.get(SESSION)?.cliSessionId === THREAD)
  return { ...harness, first, adapter, agent: harness.registered[0] as ExecutorAgent }
}

async function until(predicate: () => boolean): Promise<void> {
  for (let tries = 0; tries < 100 && !predicate(); tries++) await delay(5)
  assert.ok(predicate(), '等待账号续派或反馈完成')
}

test('F054 AC-004：存活会话的注册表续派在账号核验失败时拒绝提交 turn', async t => {
  const h = await setup()
  t.after(() => h.first.dispose())
  const before = h.store.records.get(SESSION)
  h.first.checkCodexAccount = async () => { throw accountRejected() }
  await assert.rejects(h.registry.continue({ sessionId: SESSION, prompt: '不能送到原 CLI' }), structuredDenial)
  assert.deepEqual(h.first.prompts, [])
  assert.equal(h.adapter.opened.length, 1)
  assert.deepEqual(h.store.records.get(SESSION), before)
})

test('F054 AC-004：dsh 直接续派保持同步签名，并可观察到异步账号拒绝', async t => {
  const h = await setup()
  t.after(() => h.first.dispose())
  const before = h.store.records.get(SESSION)
  h.first.checkCodexAccount = async () => { throw accountRejected() }
  const result = h.agent.followup({ source: { kind: 'user', rpcId: 'direct' }, content: [{ type: 'text', text: '不能送到原 CLI' }] })
  assert.equal(result, undefined)
  await until(() => h.logs.some(line => line.includes(REASON)))
  assert.deepEqual(h.first.prompts, [])
  assert.equal(h.adapter.opened.length, 1)
  assert.deepEqual(h.store.records.get(SESSION), before)
})

test('F054 AC-004：账号移除后仍存活的旧进程不可续派，禁止回退默认执行器', async t => {
  const h = await setup()
  t.after(() => h.first.dispose())
  const remove = h.registry.register(h.adapter)
  const fallback = fakeAdapter()
  h.registry.register(fallback)
  remove()
  const before = h.store.records.get(SESSION)
  await assert.rejects(h.registry.continue({ sessionId: SESSION, prompt: '这个账号已移除' }), structuredDenial)
  assert.deepEqual(h.first.prompts, [])
  assert.deepEqual(fallback.opened, [])
  assert.deepEqual(h.store.records.get(SESSION), before)
})

test('F054 AC-004：宿主重启且额外账号已移除时，冷接管按原记录明确拒绝', async () => {
  const fallback = fakeAdapter()
  let takeovers = 0
  const h = makeRegistry(fallback, fakePersistence(), {}, { takeover: async () => { takeovers++ } })
  const record = newOwnedSession(SESSION, EXECUTOR, 'local', 1, THREAD, '/repo')
  await h.store.upsert(record)
  await assert.rejects(h.registry.takeover(SESSION), structuredDenial)
  assert.equal(takeovers, 0)
  assert.deepEqual(fallback.opened, [])
  assert.deepEqual(h.store.records.get(SESSION), record)
})

test('F054 AC-004：失效的存活进程只回收一次，并在原 thread 上续派', { timeout: 2000 }, async t => {
  const h = await setup()
  const replacement = Object.assign(fakeSession(EXECUTOR), { checkCodexAccount: async (): Promise<'ready' | 'restart'> => 'ready' })
  t.after(async () => { await h.first.dispose(); await replacement.dispose() })
  h.first.checkCodexAccount = async () => 'restart'
  const opened: AdapterOpenInput[] = []
  let recycles = 0
  Object.assign(h.first, { recycle: async () => {
    recycles++
    h.first.emit({ kind: 'status', state: 'exited', at: 3, elapsedMs: 0 })
  } })
  Object.assign(h.adapter, { checkCodexAccount: async () => undefined, open: async (input: AdapterOpenInput) => {
    opened.push(input)
    return replacement
  } })
  const before = h.store.records.get(SESSION)
  const continued = h.registry.continue({ sessionId: SESSION, prompt: '只能用原 thread' })
  const recycle = h.registry.recycleSession(SESSION)
  const [accepted] = await Promise.all([continued, recycle])
  assert.equal(accepted.sessionId, SESSION)
  assert.equal(recycles, 1)
  assert.deepEqual(opened.map(input => input.resumeSessionId), [THREAD])
  assert.deepEqual(h.first.prompts, [])
  assert.deepEqual(replacement.prompts, ['只能用原 thread'])
  assert.equal(h.store.records.get(SESSION)?.executorId, before?.executorId)
  assert.equal(h.store.records.get(SESSION)?.cliSessionId, THREAD)
})

test('F054 AC-003：升级前的持久绑定经默认 codex 恢复其 thread', async t => {
  const previous = ownedSessionRecordSchema.parse({
    sessionId: 'legacy-room', executorId: 'codex', runtimeId: 'local', cliSessionId: 'legacy-thread',
    workspace: '/legacy-worktree', state: 'registered', schemaVersion: 1, createdAt: 1, lastObservedAt: 2,
  })
  const defaultCodex = fakeAdapter()
  const extraCodex = fakeAdapter({ descriptor: descriptor({ id: EXECUTOR }) })
  const h = makeRegistry(defaultCodex, fakePersistence())
  h.registry.register(extraCodex)
  await h.store.upsert(previous)
  const opened = await h.registry.openForTakeover(previous)
  t.after(() => opened.dispose())
  assert.equal(opened.executorId, 'codex')
  assert.equal(defaultCodex.opened.length, 1)
  const input = defaultCodex.opened[0] as AdapterOpenInput
  assert.equal(input.resumeSessionId, 'legacy-thread')
  assert.equal(input.workspace, '/legacy-worktree')
  assert.deepEqual(extraCodex.opened, [])
  const saved = await h.store.get(previous.sessionId)
  assert.equal(saved?.executorId, previous.executorId)
  assert.equal(saved?.cliSessionId, previous.cliSessionId)
})
