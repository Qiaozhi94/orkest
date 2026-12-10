/**
 * F033-CODE-028 / 037：执行器存储域持锁后才打开——锁被拒时任何读写都不打开存储域（不碰数据根），直接读写也一样
 * （原用例只走 claim 路径，claim 自己就会因锁被拒跳过，删掉取锁闸仍绿）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { lockGatedStore } from '../src/locked-store.ts'
import { newOwnedSession } from '../src/owned-session.ts'
import type { OwnedSessionStore } from '../src/owned-session.ts'

function fakeStore() {
  let opens = 0
  const rows = new Map<string, ReturnType<typeof newOwnedSession>>()
  const store: OwnedSessionStore = {
    async open() { opens += 1 }, async close() {},
    async get(id) { return rows.get(id) }, async list() { return [...rows.values()] },
    async upsert(r) { rows.set(r.sessionId, r) }, async markState() {},
  }
  return { store, opens: () => opens }
}

test('锁被拒：直接 get / upsert 都不打开存储域，结构化报错写明原因', async () => {
  const f = fakeStore()
  const denied = { acquire: async () => ({ ok: false as const, message: '另一个 Orkest 实例（pid 1）' }) }
  const { store, everOpened } = lockGatedStore(f.store, () => denied, () => {})
  await assert.rejects(store.get('s1'), /存储域未打开：另一个 Orkest 实例/u)
  await assert.rejects(store.upsert(newOwnedSession('s1', 'codex', 'local', 0, 'cli')), /存储域未打开/u)
  assert.equal(f.opens(), 0)
  assert.equal(everOpened(), false)
})

test('拿到锁：只打开一次（并发合流）；之前失败过可重试；没有锁服务直接打开', async () => {
  const f = fakeStore()
  let allow = false
  const lock = { acquire: async () => (allow ? { ok: true as const } : { ok: false as const, message: 'busy' }) }
  const { store, everOpened } = lockGatedStore(f.store, () => lock, () => {})
  await assert.rejects(store.list())
  allow = true
  await Promise.all([store.list(), store.get('x'), store.list()])
  assert.equal(f.opens(), 1)
  assert.equal(everOpened(), true)
  const g = fakeStore()
  await lockGatedStore(g.store, () => undefined, () => {}).store.list()
  assert.equal(g.opens(), 1)
})
