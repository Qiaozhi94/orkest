/**
 * BUG-20261005001 — 启动 claim 偶发「already owned by an active write handle」：
 * - 本进程内：启动 claim 与 Core 启动对账的接管并发给同一会话取写句柄，各开一次就撞上自己——合流成一次；
 * - 跨进程：旧实例退出慢于新实例启动，内核锁要几秒才放——对写所有权冲突退避重试，到上限仍失败才 fail loud。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { newOwnedSession } from '../src/owned-session.ts'
import type { OwnedSessionRecord, OwnedSessionState, OwnedSessionStore } from '../src/owned-session.ts'
import { claimOnActivation, claimSession, retryConflictedClaims, takeoverSession } from '../src/takeover.ts'
import type { PersistedHandleLike, TakeoverDeps } from '../src/takeover.ts'

/** 上游的写所有权冲突（同名错误：进程内占用与跨进程内核锁都是它）。 */
function alreadyOwned(id: string): Error {
  const error = new Error(`session "${id}" is already owned by an active write handle`)
  error.name = 'SessionAlreadyOwnedError'
  return error
}

function fakeHandle(): PersistedHandleLike {
  return { header: {}, inheritedEventCount: 0, read: async () => ({ events: [], eventState: 'detached' }), append: async () => undefined, close: async () => undefined }
}

/** 一个插件实例：写句柄打开要等一拍（让并发交错）；`busy` 里的会话前 n 次 open 报被占用。 */
function instance(busy = new Map<string, number>()) {
  const rows = new Map<string, OwnedSessionRecord>()
  const writers = new Set<string>()
  const opens: string[] = []
  const log: string[] = []
  const store: OwnedSessionStore = {
    async open() {}, async close() {},
    async get(id) { return rows.get(id) },
    async list() { return [...rows.values()] },
    async upsert(record) { rows.set(record.sessionId, record) },
    async markState(id: string, state: OwnedSessionState, at: number) { const r = rows.get(id); if (r !== undefined) rows.set(id, { ...r, state, lastObservedAt: at }) },
  }
  const deps: TakeoverDeps = {
    persistence: {
      async open(id) {
        opens.push(id)
        await new Promise(resolve => { setTimeout(resolve, 5) })
        const left = busy.get(id) ?? 0
        if (left > 0) { busy.set(id, left - 1); throw alreadyOwned(id) }
        if (writers.has(id)) throw alreadyOwned(id)
        writers.add(id)
        return fakeHandle()
      },
    },
    sessions: {
      prepare: id => ({ id, append: () => undefined }),
      enter: () => () => undefined,
      announce: () => undefined,
    },
    agents: { register: () => () => undefined },
    store,
    runtimeId: 'local',
    makeAgent: (_session, id) => ({ id }),
    now: () => 1,
    log: message => { log.push(message) },
  }
  const seed = (id: string, state: OwnedSessionState = 'registered'): void => {
    rows.set(id, { ...newOwnedSession(id, 'codex', 'local', 0, `cli-${id}`), state })
  }
  return { deps, rows, opens, log, seed }
}

test('BUG-20261005001：启动 claim 与对账接管并发——同一会话只开一次写句柄，两边都成功，记录停在 registered 不被改回 claimed', async () => {
  const { deps, rows, opens, seed } = instance()
  seed('s1')
  const [outcomes] = await Promise.all([claimOnActivation(deps), takeoverSession(deps, 's1')])
  assert.deepEqual(opens, ['s1'], '合流成一次 open（原来各开一次，后到的撞上本进程的写句柄）')
  assert.deepEqual(outcomes.map(o => o.state), ['claimed'])
  assert.equal(rows.get('s1')?.state, 'registered')
})

test('BUG-20261005001：写所有权被占（旧实例还没放锁）→ 退避重试拿到；到上限仍被占用才 fail loud', async () => {
  const quick = { delays: [0, 0, 0], sleep: async () => undefined }
  const ok = instance(new Map([['s1', 2]]))
  ok.seed('s1')
  const first = await claimOnActivation(ok.deps)
  assert.deepEqual(first.map(o => [o.state, o.conflict]), [['failed', true]])
  const retried = await retryConflictedClaims(ok.deps, first, quick)
  assert.deepEqual(retried.map(o => o.state), ['claimed'], '旧实例放锁后重试拿到')
  assert.equal(ok.rows.get('s1')?.state, 'claimed')

  const stuck = instance(new Map([['s2', 99]]))
  stuck.seed('s2')
  const final = await retryConflictedClaims(stuck.deps, await claimOnActivation(stuck.deps), quick)
  assert.deepEqual(final.map(o => o.state), ['failed'])
  assert.ok(stuck.log.some(line => /claim still failing after retries/u.test(line) && /另一个 dsh 实例/u.test(line)), '到上限仍被占用：日志写明可能有另一个实例')
})

test('BUG-20261005001：只重试写所有权冲突——未知会话不重试；插件卸载（中止）后停止重试', async () => {
  const { deps, opens } = instance()
  const unknown = await claimSession(deps, 'nope')
  const result = await retryConflictedClaims(deps, [unknown], { delays: [0], sleep: async () => undefined })
  assert.deepEqual([result.length, opens.length], [0, 0], '未知会话不进重试')

  const busy = instance(new Map([['s3', 99]]))
  busy.seed('s3')
  const controller = new AbortController()
  const first = await claimOnActivation(busy.deps)
  const before = busy.opens.length
  controller.abort()
  await retryConflictedClaims(busy.deps, first, { delays: [0, 0], sleep: async () => undefined, signal: controller.signal })
  assert.equal(busy.opens.length, before, '中止后不再取写句柄')
})

test('F033-CODE-041：重试中途卸载（中止）——本轮还没轮到的会话不再取写句柄', async () => {
  const busy = instance(new Map([['a', 1], ['b', 1]]))
  busy.seed('a')
  busy.seed('b')
  const first = await claimOnActivation(busy.deps)
  assert.deepEqual(first.map(o => o.conflict), [true, true])
  const controller = new AbortController()
  const before = busy.opens.length
  // 第一次重试里，a 取写句柄的同时插件卸载。
  const original = busy.deps.persistence.open.bind(busy.deps.persistence)
  ;(busy.deps.persistence as { open: typeof original }).open = async (id, access) => { if (id === 'a') controller.abort(); return original(id, access) }
  await retryConflictedClaims(busy.deps, first, { delays: [0, 0], sleep: async () => undefined, signal: controller.signal })
  assert.deepEqual(busy.opens.slice(before), ['a'], '中止之后 b 不再取写句柄')
})
