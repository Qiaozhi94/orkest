/**
 * BUG-20260929011 — 成员进程退出后同一实例内续派：原地复活（按 `cliSessionId` 续接新进程、换进原 agent），
 * 不释放、不走接管。释放写句柄的空档里 dsh 会把会话自带恢复成自己的 agent，接管随即撞上写句柄、换新会话。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { fakeAdapter, fakePersistence, fakeSession, makeRegistry } from './support/registry-harness.ts'

const START = { executorId: 'codex', workspace: '/tmp/ws', prompt: '跑一轮' }
const tick = () => new Promise<void>(resolve => { setTimeout(resolve, 10) })

/** 每次 open 给一个新的假会话（第一次是 start，之后是复活）。 */
function revivingAdapter() {
  const sessions = [fakeSession(), fakeSession(), fakeSession()]
  const base = fakeAdapter({ session: sessions[0] })
  const opened: { resumeSessionId?: string }[] = []
  const adapter = {
    ...base,
    async open(input: { resumeSessionId?: string }) {
      opened.push(input)
      const next = sessions[opened.length - 1]
      if (next === undefined) throw new Error('open 次数超出用例预期')
      return next
    },
  }
  return { adapter: adapter as unknown as typeof base, sessions, opened }
}

test('BUG-20260929011：进程退出不释放——agent 仍注册、会话不撤下，只是不再报可达', async () => {
  const { adapter, sessions } = revivingAdapter()
  const { registry, unregisters } = makeRegistry(adapter, fakePersistence())
  await registry.start({ ...START, sessionId: 's1' })
  sessions[0]!.emit({ kind: 'status', state: 'exited', at: 1, elapsedMs: 0 } as never)
  await tick()
  assert.equal(await registry.sessionAlive('s1'), false, '进程已退出')
  assert.equal(unregisters(), 0, '退出不注销 agent：注销后浏览器一查会话，dsh 就会自带恢复抢走写句柄')
})

test('BUG-20260929011：退出后续派走原地复活——按 cliSessionId 续接新进程、同一 agent 继续收发；再退出仍能复活', async () => {
  const { adapter, sessions, opened } = revivingAdapter()
  const { registry, registered, unregisters, created } = makeRegistry(adapter, fakePersistence())
  await registry.start({ ...START, sessionId: 's1' })
  sessions[0]!.emit({ kind: 'status', state: 'running', sessionId: 'cli-1', at: 1, elapsedMs: 0 } as never)
  sessions[0]!.emit({ kind: 'status', state: 'exited', at: 1, elapsedMs: 0 } as never)
  await tick()

  await registry.takeover('s1')
  assert.equal(opened[1]?.resumeSessionId, 'cli-1', '按记录的 CLI 会话 id 续接，不新起会话')
  assert.equal(await registry.sessionAlive('s1'), true)
  assert.equal(sessions[0]!.disposed, true, '已退出的旧适配器会话被收掉')
  await registry.continue({ sessionId: 's1', prompt: '接着做' })
  assert.deepEqual(sessions[1]!.prompts, ['接着做'], '续派交给新进程')
  // 旧进程流的尾巴不得盖掉新进程的状态。
  sessions[0]!.emit({ kind: 'status', state: 'exited', at: 1, elapsedMs: 0 } as never)
  await tick()
  assert.equal(await registry.sessionAlive('s1'), true, '旧流的 exited 不算数')

  sessions[1]!.emit({ kind: 'status', state: 'exited', at: 1, elapsedMs: 0 } as never)
  await tick()
  await registry.takeover('s1')
  assert.equal(opened.length, 3)
  assert.equal(await registry.sessionAlive('s1'), true, '复活来的会话再次退出后仍能复活')
  assert.deepEqual([registered.length, unregisters(), created.length], [1, 0, 1], '全程一个 agent、一个 dsh 会话：不重新注册、不重新建')
})

test('BUG-20260929011：复活——记录缺 cliSessionId 不起进程；并发复活合流成一次拉起', async () => {
  const bare = revivingAdapter()
  const a = makeRegistry(bare.adapter, fakePersistence())
  await a.registry.start({ ...START, sessionId: 's1' })
  bare.sessions[0]!.emit({ kind: 'status', state: 'exited', at: 1, elapsedMs: 0 } as never)
  await tick()
  const { cliSessionId: _dropped, ...legacy } = a.store.records.get('s1')!
  a.store.records.set('s1', legacy)
  await assert.rejects(a.registry.takeover('s1'), { code: 'unknown_session' })
  assert.equal(bare.opened.length, 1, '缺 cliSessionId 时零副作用')

  const { adapter, sessions, opened } = revivingAdapter()
  const { registry } = makeRegistry(adapter, fakePersistence())
  await registry.start({ ...START, sessionId: 's2' })
  sessions[0]!.emit({ kind: 'status', state: 'running', sessionId: 'cli-2', at: 1, elapsedMs: 0 } as never)
  sessions[0]!.emit({ kind: 'status', state: 'exited', at: 1, elapsedMs: 0 } as never)
  await tick()
  await Promise.all([registry.takeover('s2'), registry.takeover('s2')])
  assert.equal(opened.length, 2, '并发续派只拉起一个新进程')
})
