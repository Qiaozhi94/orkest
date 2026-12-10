/**
 * F011 T022（IR-003）——会话列表推送流：首条到达即 ready；断开后保留旧列表并标重连中，退避后重订阅、首条到达即恢复；
 * 从未到达就断开 → error；dispose 后不再订阅。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { createRoomListSource } from '../src/client/views/threads/room-list.ts'

function channel<T>() {
  const queue: T[] = []
  let wake: (() => void) | undefined
  let failure: unknown
  let done = false
  return {
    push(v: T) { queue.push(v); wake?.() },
    fail(e: unknown) { failure = e; wake?.() },
    end() { done = true; wake?.() },
    iterable: (async function* () {
      while (true) {
        while (queue.length > 0) yield queue.shift() as T
        if (failure !== undefined) throw failure
        if (done) return
        await new Promise<void>(r => { wake = r })
      }
    })(),
  }
}
const tick = () => new Promise(r => setTimeout(r, 5))

test('首条到达 ready；断开保留旧列表标重连；退避后重订阅，首条到达恢复', async () => {
  const chans: ReturnType<typeof channel<readonly never[]>>[] = []
  const src = createRoomListSource(() => { const c = channel<readonly never[]>(); chans.push(c); return c.iterable }, { retryMs: 5 })
  assert.equal(src.get().status, 'loading')
  chans[0]?.push([])
  await tick()
  assert.deepEqual(src.get(), { status: 'ready', rows: [], reconnecting: false })
  chans[0]?.fail(new Error('断了'))
  await tick()
  assert.equal(src.get().status === 'ready' && src.get().status === 'ready' ? (src.get() as { reconnecting: boolean }).reconnecting : undefined, true)
  await new Promise(r => setTimeout(r, 20))
  assert.equal(chans.length, 2, '重订阅')
  chans[1]?.push([])
  await tick()
  assert.deepEqual(src.get(), { status: 'ready', rows: [], reconnecting: false })
  src.dispose()
})

test('从未到达就断开 → error；dispose 后不再重订阅', async () => {
  const chans: ReturnType<typeof channel<readonly never[]>>[] = []
  const src = createRoomListSource(() => { const c = channel<readonly never[]>(); chans.push(c); return c.iterable }, { retryMs: 5 })
  chans[0]?.fail(new Error('连不上'))
  await tick()
  assert.deepEqual(src.get(), { status: 'error', message: '连不上' })
  src.dispose()
  await new Promise(r => setTimeout(r, 20))
  assert.equal(chans.length, 1)
})

/** next 永不 resolve、记 return 次数的流（F011-CODE-008）。 */
function hanging(): { iterable: AsyncIterable<never>; readonly returns: number } {
  let returns = 0
  return {
    iterable: { [Symbol.asyncIterator]: () => ({ next: () => new Promise<IteratorResult<never>>(() => {}), return: async () => { returns += 1; return { value: undefined, done: true } } }) },
    get returns() { return returns },
  }
}

test('F011-CODE-008：等推送期间 dispose 立即结束迭代器（取消传到网关流），不等下一次推送', async () => {
  const h = hanging()
  const source = createRoomListSource(() => h.iterable)
  await tick()
  source.dispose()
  await tick()
  assert.equal(h.returns, 1)
})

test('F011-CODE-008：反复切面——每个 source 卸载都结束自己的流；重连退避中 dispose 不再订阅', async () => {
  const streams: ReturnType<typeof hanging>[] = []
  for (let i = 0; i < 3; i += 1) {
    const source = createRoomListSource(() => { const h = hanging(); streams.push(h); return h.iterable })
    await tick()
    source.dispose()
  }
  await tick()
  assert.deepEqual(streams.map(s => s.returns), [1, 1, 1])
  let calls = 0
  const c = channel<readonly never[]>()
  const source = createRoomListSource(() => { calls += 1; return c.iterable }, { retryMs: 20 })
  c.end()
  await tick()
  source.dispose()
  await new Promise(r => setTimeout(r, 40))
  assert.equal(calls, 1)
})

test('F011-CODE-014：开流同步抛错（watch 或迭代器工厂）——进入 error 态并退避重开，重开成功即 ready；dispose 后不再重开', async () => {
  for (const kind of ['watch', 'iterator'] as const) {
    let calls = 0
    const c = channel<readonly never[]>()
    const source = createRoomListSource(() => {
      calls += 1
      if (calls === 1) {
        if (kind === 'watch') throw new Error('remote unavailable')
        return { [Symbol.asyncIterator]: () => { throw new Error('remote unavailable') } }
      }
      return c.iterable
    }, { retryMs: 5 })
    await tick()
    const s = source.get()
    assert.ok(s.status === 'error' || s.status === 'ready', `${kind}：${s.status}`)
    c.push([])
    await new Promise(r => setTimeout(r, 30))
    assert.equal(source.get().status, 'ready', kind)
    assert.ok(calls >= 2, kind)
    source.dispose()
  }
  let calls = 0
  const source = createRoomListSource(() => { calls += 1; throw new Error('remote unavailable') }, { retryMs: 5 })
  await tick()
  assert.deepEqual(source.get(), { status: 'error', message: 'remote unavailable' })
  source.dispose()
  const after = calls
  await new Promise(r => setTimeout(r, 30))
  assert.equal(calls, after, 'dispose 后不再重开')
})
