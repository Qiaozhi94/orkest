/**
 * F014 T011（spec FR-014；design §4「回收引起的 exited」、§5「空闲回收」第四、五条；静默失效 #19）——共享层的回收编排。
 *
 * 锁：
 * - `recycleSession` 在会话闸内调适配器的 `recycle`；回收期间发出的 `status: exited` 在事件中心（所有事件的唯一漏斗）打上
 *   `cause: 'recycled'`，订阅者（Core）据它认出这不是崩溃；回收结束后的普通退出不带 cause；
 * - 回收后 agent 照旧注册、不注销、不释放（#19），只是不再存活；之后续派原地复活；
 * - 适配器没有 `recycle` 动词 → `unsupported`、不碰进程；进程不在 → `skipped`；进程拒绝退出 → `failed`、仍存活。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { ExecutorEvent } from '@qiaozhi/orkest-contracts'

import { fakeAdapter, fakePersistence, fakeSession, makeRegistry } from './support/registry-harness.ts'

const START = { executorId: 'codex', workspace: '/tmp/ws', prompt: '跑一轮' }
const tick = () => new Promise<void>(resolve => { setTimeout(resolve, 10) })

function recyclable(onRecycle: (s: ReturnType<typeof fakeSession>) => void = s => { s.emit({ kind: 'status', state: 'exited', at: 2, elapsedMs: 0 } as never) }) {
  const sessions = [fakeSession(), fakeSession()]
  for (const s of sessions) Object.assign(s, { recycle: async () => { onRecycle(s); await tick() } })
  const base = fakeAdapter({ session: sessions[0] })
  let opens = 0
  const adapter = { ...base, async open() { opens += 1; return sessions[opens - 1] } }
  return { adapter: adapter as unknown as typeof base, sessions, opens: () => opens }
}

async function collect(events: AsyncIterable<ExecutorEvent>, into: ExecutorEvent[]): Promise<void> {
  for await (const e of events) into.push(e)
}

test('回收：exited 打上 cause recycled；agent 不注销、会话不释放；续派原地复活', async () => {
  const { adapter, sessions, opens } = recyclable()
  const { registry, unregisters } = makeRegistry(adapter, fakePersistence())
  await registry.start({ ...START, sessionId: 's1' })
  sessions[0]!.emit({ kind: 'status', state: 'running', sessionId: 'cli-1', at: 1, elapsedMs: 0 } as never)
  sessions[0]!.emit({ kind: 'status', state: 'idle', at: 1, elapsedMs: 0 } as never)
  await tick()
  const seen: ExecutorEvent[] = []
  void collect(registry.events('s1'), seen)

  assert.equal(await registry.recycleSession('s1'), 'recycled')
  await tick()
  const exited = seen.find(e => e.kind === 'status' && e.state === 'exited') as { cause?: string } | undefined
  assert.equal(exited?.cause, 'recycled', '订阅者看到的 exited 带 cause')
  assert.equal(await registry.sessionAlive('s1'), false)
  assert.equal(unregisters(), 0, '#19：回收不注销 agent')

  await registry.continue({ sessionId: 's1', prompt: '回收后续派' })
  assert.equal(opens(), 2, '续派原地复活')
  assert.deepEqual(sessions[1]!.prompts, ['回收后续派'])
})

test('回收之外的退出不带 cause', async () => {
  const { adapter, sessions } = recyclable()
  const { registry } = makeRegistry(adapter, fakePersistence())
  await registry.start({ ...START, sessionId: 's1' })
  const seen: ExecutorEvent[] = []
  void collect(registry.events('s1'), seen)
  sessions[0]!.emit({ kind: 'status', state: 'exited', at: 1, elapsedMs: 0 } as never)
  await tick()
  const exited = seen.find(e => e.kind === 'status' && e.state === 'exited') as { cause?: string } | undefined
  assert.ok(exited !== undefined)
  assert.equal(exited.cause, undefined)
})

test('没有 recycle 动词 → unsupported、不碰进程；进程不在 → skipped；拒绝退出 → failed 且仍存活', async () => {
  const plain = fakeSession()
  const a = makeRegistry(fakeAdapter({ session: plain }), fakePersistence())
  await a.registry.start({ ...START, sessionId: 's1' })
  assert.equal(await a.registry.recycleSession('s1'), 'unsupported')
  assert.equal(plain.disposed, false)
  assert.equal(await a.registry.recycleSession('nope'), 'skipped')

  const stubborn = recyclable(() => { /* 不退出 */ })
  const b = makeRegistry(stubborn.adapter, fakePersistence())
  await b.registry.start({ ...START, sessionId: 's2' })
  stubborn.sessions[0]!.emit({ kind: 'status', state: 'running', sessionId: 'cli-2', at: 1, elapsedMs: 0 } as never)
  stubborn.sessions[0]!.emit({ kind: 'status', state: 'idle', at: 1, elapsedMs: 0 } as never)
  await tick()
  assert.equal(await b.registry.recycleSession('s2'), 'failed')
  assert.equal(await b.registry.sessionAlive('s2'), true)
})

test('F014-CODE-002：回收动词不返回——限时放开闸，结论 failed；之后的续派有结局，不挂起', async () => {
  const session = fakeSession()
  Object.assign(session, { recycle: () => new Promise<void>(() => undefined) })
  const adapter = fakeAdapter({ session })
  const keep = setInterval(() => undefined, 1000) // 计时器已 unref，别让事件循环排空
  const { registry, logs } = makeRegistry(adapter, fakePersistence(), {}, { recycleWaitMs: 20 } as never)
  await registry.start({ ...START, sessionId: 's1' })
  session.emit({ kind: 'status', state: 'running', sessionId: 'cli-1', at: 1, elapsedMs: 0 } as never)
  session.emit({ kind: 'status', state: 'idle', at: 1, elapsedMs: 0 } as never)
  await tick()
  assert.equal(await registry.recycleSession('s1'), 'failed')
  assert.ok(logs.some(l => /没有结束/u.test(l)), logs.join('|'))
  const outcome = await Promise.race([registry.continue({ sessionId: 's1', prompt: '回收卡住后续派' }).then(() => 'done', () => 'rejected'), new Promise<string>(resolve => { setTimeout(() => { resolve('hang') }, 300) })])
  clearInterval(keep)
  assert.notEqual(outcome, 'hang', '闸已放开')
})

test('F014-CODE-011：回收排在续派之后——进闸时已不空闲就跳过，不结束刚受理的轮次', async () => {
  const { adapter, sessions } = recyclable()
  const { registry } = makeRegistry(adapter, fakePersistence())
  await registry.start({ ...START, sessionId: 's1' })
  sessions[0]!.emit({ kind: 'status', state: 'running', sessionId: 'cli-1', at: 1, elapsedMs: 0 } as never)
  await tick()
  assert.equal(await registry.recycleSession('s1'), 'skipped', '还在跑')
  assert.equal(await registry.sessionAlive('s1'), true)
})

test('F014-CODE-010 / TR-001：复活写一行日志（会话、执行器、结论）', async () => {
  const { adapter, sessions } = recyclable()
  const { registry, logs } = makeRegistry(adapter, fakePersistence())
  await registry.start({ ...START, sessionId: 's1' })
  sessions[0]!.emit({ kind: 'status', state: 'running', sessionId: 'cli-1', at: 1, elapsedMs: 0 } as never)
  sessions[0]!.emit({ kind: 'status', state: 'idle', at: 1, elapsedMs: 0 } as never)
  await tick()
  assert.equal(await registry.recycleSession('s1'), 'recycled')
  await tick()
  await registry.continue({ sessionId: 's1', prompt: '续派' })
  assert.ok(logs.some(l => /s1 · codex → 复活成功/u.test(l)), logs.join('|'))
})

test('F014-CODE-003：注册表把最近事件时刻交给回收器（两次扫描之间跑完的一轮靠它重新起算）', async () => {
  const { adapter, sessions } = recyclable()
  const { registry } = makeRegistry(adapter, fakePersistence())
  await registry.start({ ...START, sessionId: 's1' })
  sessions[0]!.emit({ kind: 'status', state: 'running', sessionId: 'cli-1', at: 1234, elapsedMs: 0 } as never)
  sessions[0]!.emit({ kind: 'status', state: 'idle', at: 5678, elapsedMs: 0 } as never)
  await tick()
  assert.equal(registry.idleFacts('s1')?.lastActivityAt, 5678)
})

test('F014-CODE-017：回收超时后状态如实——页面回收中、不重发不空等；迟到的退出仍带 cause，之后续派复活', async () => {
  const keep = setInterval(() => undefined, 1000) // 计时器已 unref，别让事件循环排空
  try {
    let finish: () => void = () => undefined
    let verbs = 0
    const first = fakeSession()
    const second = fakeSession()
    Object.assign(first, { recycle: () => { verbs += 1; return new Promise<void>(resolve => { finish = resolve }) } })
    const base = fakeAdapter({ session: first })
    let opens = 0
    const adapter = { ...base, async open() { opens += 1; return opens === 1 ? first : second } }
    const { registry } = makeRegistry(adapter as unknown as typeof base, fakePersistence(), {}, { recycleWaitMs: 20 } as never)
    await registry.start({ ...START, sessionId: 's1' })
    first.emit({ kind: 'status', state: 'running', sessionId: 'cli-1', at: 1, elapsedMs: 0 } as never)
    first.emit({ kind: 'status', state: 'idle', at: 1, elapsedMs: 0 } as never)
    await tick()
    const seen: ExecutorEvent[] = []
    void collect(registry.events('s1'), seen)

    assert.equal(await registry.recycleSession('s1'), 'failed')
    assert.equal(registry.idleFacts('s1')?.recycling, true, '动词没结束：页面按回收中')
    const started = Date.now()
    assert.equal(await registry.recycleSession('s1'), 'failed')
    assert.equal(verbs, 1, '不重发')
    assert.ok(Date.now() - started < 15, '不再空等一个上限')

    first.emit({ kind: 'status', state: 'exited', at: 2, elapsedMs: 0 } as never)
    finish()
    await tick()
    assert.equal((seen.find(e => e.kind === 'status' && e.state === 'exited') as { cause?: string } | undefined)?.cause, 'recycled', '迟到的退出仍是回收退出')
    assert.equal(registry.idleFacts('s1')?.recycling, undefined, '动词结束即撤标记')
    await registry.continue({ sessionId: 's1', prompt: '进程退出后续派' })
    assert.equal(opens, 2, '之后照常复活')
  } finally { clearInterval(keep) }
})

test('F014-CODE-022 / TR-001：复活失败写一行日志并把错抛回', async () => {
  const { adapter, sessions } = recyclable()
  const failing = { ...adapter, async open() { throw new Error('拉不起来') } }
  let opened = false
  const wrapped = { ...adapter, async open(...args: unknown[]) { if (opened) return failing.open(); opened = true; return (adapter.open as (...a: unknown[]) => Promise<unknown>)(...args) } }
  const { registry, logs } = makeRegistry(wrapped as unknown as typeof adapter, fakePersistence())
  await registry.start({ ...START, sessionId: 's1' })
  sessions[0]!.emit({ kind: 'status', state: 'running', sessionId: 'cli-1', at: 1, elapsedMs: 0 } as never)
  sessions[0]!.emit({ kind: 'status', state: 'idle', at: 1, elapsedMs: 0 } as never)
  await tick()
  assert.equal(await registry.recycleSession('s1'), 'recycled')
  await tick()
  await assert.rejects(registry.continue({ sessionId: 's1', prompt: '续派' }))
  assert.ok(logs.some(l => /s1 · codex → 复活失败：.*拉不起来/u.test(l)), logs.join('|'))
})
