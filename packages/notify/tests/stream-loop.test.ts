/**
 * F020 浏览器半边的推送流保活循环与收件箱失败态（F020-CODE-005）：服务端推完 `{ ok: false, … }` 即结束流（记录库打不开，
 * 重试 = 重新订阅），浏览器不得把这次正常结束再当失败、用「连接已结束」盖掉真正原因；随后的退避重开照常。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { NotifyApi } from '../src/client/api.ts'
import { createNotifyController } from '../src/client/controller.ts'
import { inboxPanelOf } from '../src/client/inbox-model.ts'
import { RETRY_FIRST_MS, runStreamLoop } from '../src/client/stream-loop.ts'
import type { InboxView } from '../src/types.ts'
import { fakeClock } from './support/fake-clock.ts'

const flush = async (): Promise<void> => { for (let i = 0; i < 5; i += 1) await new Promise(resolve => { setImmediate(resolve) }) }

const UNAVAILABLE: InboxView = { ok: false, code: 'unavailable', message: '存储域打不开：实例锁被另一个 Orkest 实例持有', channels: { inApp: true, desktop: true } }

/** 每次打开推完 `items` 即正常结束的流。 */
function finite<T>(items: readonly T[]): { open: (signal: AbortSignal) => AsyncIterable<T>; opens: () => number } {
  let opens = 0
  return {
    open: () => { opens += 1; return (async function* () { yield* items })() },
    opens: () => opens,
  }
}

test('CODE-005：终态失败项（ok:false）之后的正常结束不再报「连接已结束」；照常退避重开', async () => {
  const clock = fakeClock()
  const ac = new AbortController()
  const stream = finite([UNAVAILABLE])
  const items: InboxView[] = []
  const failures: string[] = []
  runStreamLoop(stream.open, ac.signal, clock, { onItem: v => { items.push(v) }, onFailure: m => { failures.push(m) }, terminal: v => !v.ok })
  await flush()
  assert.deepEqual(items, [UNAVAILABLE])
  assert.deepEqual(failures, [], '原因已随终态项送达：结束本身不是新的失败')
  clock.advance(RETRY_FIRST_MS)
  await flush()
  assert.equal(stream.opens(), 2, '重试 = 重新订阅（退避照旧）')
  assert.deepEqual(failures, [])
  ac.abort()
})

test('CODE-005：没有终态项就结束（意外断开）仍报「连接已结束」', async () => {
  const clock = fakeClock()
  const ac = new AbortController()
  const ready: InboxView = { ok: true, items: [], unreadCount: 0, channels: { inApp: true, desktop: true }, core: 'ready' }
  const failures: string[] = []
  runStreamLoop(finite([ready]).open, ac.signal, clock, { onItem: () => undefined, onFailure: m => { failures.push(m) }, terminal: v => !v.ok })
  await flush()
  assert.deepEqual(failures, ['连接已结束'])
  ac.abort()
})

test('CODE-005：收件箱失败态显示服务端推来的真正原因，不被「连接已结束」盖掉（退避重开后也一样）', async () => {
  const clock = fakeClock()
  const stream = finite([UNAVAILABLE])
  const never: AsyncIterable<never> = { [Symbol.asyncIterator]: () => ({ next: () => new Promise<IteratorResult<never>>(() => undefined) }) }
  const api = {
    presence: async () => ({ ok: true }),
    deliveries: () => never,
    inbox: (_pageId: string, signal: AbortSignal) => stream.open(signal),
    markRead: async () => ({ ok: true, marked: [] }),
    markAllRead: async () => ({ ok: true, marked: [] }),
    ack: async () => ({ ok: true, written: true }),
  } as unknown as NotifyApi
  const controller = createNotifyController(clock)
  try {
    controller.setApi(api)
    await flush()
    const panel = inboxPanelOf(controller.inbox.get(), { now: clock.now() })
    assert.deepEqual([panel.state, panel.errorText], ['error', `通知读取失败：${UNAVAILABLE.message}`])
    clock.advance(RETRY_FIRST_MS)
    await flush()
    assert.equal(stream.opens(), 2)
    assert.equal(inboxPanelOf(controller.inbox.get(), { now: clock.now() }).errorText, `通知读取失败：${UNAVAILABLE.message}`)
  } finally {
    controller.dispose()
  }
})
