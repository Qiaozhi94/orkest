/**
 * F002-CODE-007（检视 Round 1）：接管的副作用必须排在幂等闸**之后**。
 *
 * 原来的顺序是「先 `adapter.open()` 拉起 CLI → 再进 takeoverSession 的幂等闸」，
 * 于是重复接管与并发接管都在闸前多起了一个进程，第二个没人持有、也没人关。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { createTakeoverRunner } from '../src/takeover-runner.ts'
import type { OwnedSessionRecord } from '../src/owned-session.ts'
import type { ExecutorSession } from '../src/types.ts'

const record: OwnedSessionRecord = {
  sessionId: 's1',
  executorId: 'codex',
  runtimeId: 'local',
  cliSessionId: 'thread-1',
  state: 'registered',
  schemaVersion: 1,
  createdAt: 1,
  lastObservedAt: 1,
}

function fakeOpened(): ExecutorSession & { disposed: boolean } {
  const state = { disposed: false }
  return {
    executorId: 'codex',
    sessionRef: { executorId: 'codex', sessionId: 'thread-1' },
    events: { [Symbol.asyncIterator]: () => ({ next: async () => ({ value: undefined, done: true as const }) }) },
    async steer() {},
    async stop() {},
    async approve() {},
    async continue() {},
    async dispose() { state.disposed = true },
    get disposed() { return state.disposed },
  }
}

function runner(options: { taken?: Set<string>; attach?: (sessionId: string) => Promise<void>; record?: OwnedSessionRecord | undefined } = {}): {
  takeover: (sessionId: string) => Promise<void>
  opens: number
  attached: string[]
} {
  const taken = options.taken ?? new Set<string>()
  const attached: string[] = []
  const state = { opens: 0 }
  const takeover = createTakeoverRunner({
    record: async () => ('record' in options ? options.record : record),
    alreadyTakenOver: sessionId => taken.has(sessionId),
    open: async () => {
      state.opens += 1
      await new Promise<void>(resolve => { setTimeout(resolve, 5) })
      return fakeOpened()
    },
    attach: async sessionId => {
      if (options.attach !== undefined) await options.attach(sessionId)
      attached.push(sessionId)
      taken.add(sessionId)
    },
  })
  return { takeover, get opens() { return state.opens }, attached }
}

test('F002-CODE-007：重复接管是幂等 no-op，且**不**多起一个 CLI 会话', async () => {
  const r = runner()
  await r.takeover('s1')
  await r.takeover('s1')
  assert.equal(r.opens, 1, `重复接管只允许 open 一次，实收 ${String(r.opens)}`)
  assert.deepEqual(r.attached, ['s1'])
})

test('F002-CODE-007：并发接管合流到同一个在途操作（不各起一个进程）', async () => {
  const r = runner()
  await Promise.all([r.takeover('s1'), r.takeover('s1'), r.takeover('s1')])
  assert.equal(r.opens, 1, `并发接管只允许 open 一次，实收 ${String(r.opens)}`)
  assert.deepEqual(r.attached, ['s1'])
})

test('F002-CODE-007：接管失败时已拉起的会话被释放（不留孤儿进程）', async () => {
  let opened: (ExecutorSession & { disposed: boolean }) | undefined
  const takeover = createTakeoverRunner({
    record: async () => record,
    alreadyTakenOver: () => false,
    open: async () => { opened = fakeOpened(); return opened },
    attach: async () => { throw new Error('注册失败') },
  })
  await assert.rejects(() => takeover('s1'), /注册失败/u)
  assert.equal(opened?.disposed, true, '四步接管失败必须把已拉起的 CLI 会话关掉')
})

test('F002-CODE-007：缺 cliSessionId / 没有所有权记录时，拒绝发生在 open 之前', async () => {
  const withoutCli = runner({ record: { ...record, cliSessionId: undefined } as OwnedSessionRecord })
  await assert.rejects(() => withoutCli.takeover('s1'), /cliSessionId/u)
  assert.equal(withoutCli.opens, 0, '结构化拒绝必须零副作用')

  const unknown = runner({ record: undefined })
  await assert.rejects(() => unknown.takeover('s1'), /所有权记录/u)
  assert.equal(unknown.opens, 0)
})

test('F005-CODE-015：接管的 open 或挂载失败 → 调 abandoned 清掉该会话的路由状态（进程已不在手里）', async () => {
  const abandoned: string[] = []
  const attachFails = createTakeoverRunner({
    record: async () => record, alreadyTakenOver: () => false, open: async () => fakeOpened(),
    attach: async () => { throw new Error('注册失败') }, abandoned: id => { abandoned.push(id) },
  })
  await assert.rejects(attachFails('s1'))
  const openFails = createTakeoverRunner({
    record: async () => record, alreadyTakenOver: () => false, open: async () => { throw new Error('拉不起来') },
    attach: async () => undefined, abandoned: id => { abandoned.push(id) },
  })
  await assert.rejects(openFails('s1'))
  assert.deepEqual(abandoned, ['s1', 's1'])
})
