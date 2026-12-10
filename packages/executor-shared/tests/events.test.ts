/**
 * F002-CODE-001 / F002-CODE-012（检视 Round 1）——会话事件广播的两条可靠性要求。
 *
 * 1. **订阅晚于发布不得丢事件**：公开 API 的自然调用顺序就是 `start()` → `events(sessionId)`，
 *    两步之间 CLI 已经开始发事件。没有回放时早期的 `starting/ready/running` 必丢，
 *    快速完成的轮次连终态都看不到，审批卡更是永久不可见（没人能应答 → CLI 挂住）。
 * 2. **迭代器提前退出必须退订**：`for await … break` 是最常见的消费方式，不退订的话
 *    监听器与事件队列只增不减。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { stampEvent, type ExecutorEvent } from '@qiaozhi/orkest-contracts'

import { SessionEventHub } from '../src/events.ts'

const text = (delta: string, elapsedMs: number): ExecutorEvent =>
  stampEvent({ kind: 'text', delta }, 1_000 + elapsedMs, elapsedMs)

const approval = (requestId: string): ExecutorEvent =>
  stampEvent({ kind: 'approval_request', requestId, approvalKind: 'command_execution', detail: null }, 1_000, 5)

/** 收 n 个事件就停（带兜底超时，挂住即失败而不是挂住测试）。 */
async function take(events: AsyncIterable<ExecutorEvent>, n: number): Promise<ExecutorEvent[]> {
  const out: ExecutorEvent[] = []
  if (n === 0) return out
  const iterator = events[Symbol.asyncIterator]()
  try {
    while (out.length < n) {
      const next = await Promise.race([
        iterator.next(),
        new Promise<never>((_resolve, reject) => {
          setTimeout(() => { reject(new Error(`等事件超时：期望 ${String(n)} 条，只收到 ${String(out.length)} 条`)) }, 300)
        }),
      ])
      if (next.done === true) break
      out.push(next.value)
    }
  } finally {
    // `for await … break` 的等价动作：提前结束必须走 return()
    await iterator.return?.()
  }
  return out
}

test('F002-CODE-001：订阅晚于发布时，先前的事件必须按序回放（含审批请求）', async () => {
  const hub = new SessionEventHub()
  // start() 内部已经开始发事件，消费方还没来得及 subscribe
  hub.publish('s1', text('a', 1))
  hub.publish('s1', approval('req-1'))
  hub.publish('s1', text('b', 3))

  const received = await take(hub.subscribe('s1').events, 3)
  assert.deepEqual(received.map(e => e.kind), ['text', 'approval_request', 'text'], '必须按原序回放')
  assert.equal(received[1]?.kind === 'approval_request' ? received[1].requestId : undefined, 'req-1')
})

test('F002-CODE-001：回放之后紧接着是实时事件，且不重复、不乱序', async () => {
  const hub = new SessionEventHub()
  hub.publish('s1', text('a', 1))
  const sub = hub.subscribe('s1')
  hub.publish('s1', text('b', 2))

  const received = await take(sub.events, 2)
  assert.deepEqual(received.map(e => (e.kind === 'text' ? e.delta : e.kind)), ['a', 'b'])
  sub.close()
})

test('F002-CODE-001：回放只给本会话的事件，且释放会话后不再回放', async () => {
  const hub = new SessionEventHub()
  hub.publish('s1', text('a', 1))
  hub.publish('s2', text('x', 1))
  const received = await take(hub.subscribe('s1').events, 1)
  assert.deepEqual(received.map(e => (e.kind === 'text' ? e.delta : e.kind)), ['a'])

  hub.forget('s1')
  const sub = hub.subscribe('s1')
  const nothing = await Promise.race([
    take(sub.events, 1),
    new Promise<'空'>(resolve => { setTimeout(() => { resolve('空') }, 30) }),
  ])
  assert.equal(nothing, '空', '释放后的会话不得再回放历史事件')
  sub.close()
})

test('F002-CODE-001：回放缓冲有界，且截断必须可见（不静默丢）', async () => {
  const truncated: string[] = []
  const hub = new SessionEventHub({ replayLimit: 4, onTruncate: sessionId => { truncated.push(sessionId) } })
  for (let i = 0; i < 6; i += 1) hub.publish('s1', text(String(i), i))

  // 截断后订阅：第一条是流内缺口信号（F002-CODE-014），随后才是仅存的 N 条
  const received = await take(hub.subscribe('s1').events, 5)
  assert.deepEqual(
    received.map(e => (e.kind === 'text' ? e.delta : e.kind)),
    ['raw', '2', '3', '4', '5'],
    '只保留最近 N 条，且缺口要在流里报出来',
  )
  assert.deepEqual(truncated, ['s1'], '截断必须报一次，不得静默丢事件')
})

test('F002-CODE-012：迭代器提前退出即退订，监听器与会话键都归零', async () => {
  const hub = new SessionEventHub()
  for (let round = 0; round < 3; round += 1) {
    hub.publish('s1', text('x', round))
    await take(hub.subscribe('s1').events, 1) // for await … break，不显式 close()
  }
  assert.equal(hub.listenerCount('s1'), 0, '反复订阅 / 退出之后监听器必须归零')

  const sub = hub.subscribe('s1')
  assert.equal(hub.listenerCount('s1'), 1)
  sub.close()
  assert.equal(hub.listenerCount('s1'), 0)
  assert.equal(hub.sessionCount, 0, '最后一个订阅者退出后不得留下空的会话键')
})

/**
 * F002-CODE-014（检视 Round 2，来源 fix-regression）：001 的回放让「重复收到旧事件」
 * 成为常态，但 `ExecutorEvent` 只有 `at/elapsedMs`，没有 `seq`，`events(sessionId)` 也没有
 * 游标——消费方**没有任何办法**识别重复的文本、工具调用与已结算的审批。
 * 文档里那句「按 sessionId + seq 去重」此前没有实现对应物。
 */
test('F002-CODE-014：每个事件带会话内单调 seq（消费方据此去重）', async () => {
  const hub = new SessionEventHub()
  hub.publish('s1', text('a', 1))
  hub.publish('s1', text('b', 2))
  hub.publish('s2', text('x', 1))

  const received = await take(hub.subscribe('s1').events, 2)
  assert.deepEqual(received.map(e => e.seq), [0, 1], 'seq 必须从 0 起、会话内单调')
  const other = await take(hub.subscribe('s2').events, 1)
  assert.deepEqual(other.map(e => e.seq), [0], 'seq 按会话独立，不跨会话共享计数')
})

test('F002-CODE-014：带游标重订阅只收到新事件（断线重连不重复）', async () => {
  const hub = new SessionEventHub()
  hub.publish('s1', text('a', 1))
  hub.publish('s1', text('b', 2))
  const first = await take(hub.subscribe('s1').events, 2)
  const lastSeq = first[first.length - 1]?.seq
  assert.equal(typeof lastSeq, 'number')

  hub.publish('s1', text('c', 3))
  const resumed = await take(hub.subscribe('s1', { afterSeq: lastSeq }).events, 1)
  assert.deepEqual(resumed.map(e => (e.kind === 'text' ? e.delta : e.kind)), ['c'], '不得重放已消费的事件')
  assert.equal(resumed[0]?.seq, 2)
})

test('F002-CODE-014：回放被截断时，流内必须先给出可识别的缺口信号', async () => {
  const hub = new SessionEventHub({ replayLimit: 2 })
  for (let i = 0; i < 5; i += 1) hub.publish('s1', text(String(i), i))

  const received = await take(hub.subscribe('s1').events, 3)
  const [gap, ...rest] = received
  assert.equal(gap?.kind, 'raw', `第一条必须是缺口信号，实收 ${String(gap?.kind)}`)
  assert.equal(gap?.kind === 'raw' ? gap.sourceType : '', 'orkest/replay-gap')
  assert.deepEqual(
    gap?.kind === 'raw' ? gap.payload : undefined,
    { missingFromSeq: 0, missingToSeq: 2 },
    '缺口必须写清丢了哪一段 seq，消费方据此决定是否回读会话日志',
  )
  assert.deepEqual(rest.map(e => (e.kind === 'text' ? e.delta : e.kind)), ['3', '4'])
})

test('F002-CODE-014：游标落在已被截断的区间时同样给缺口信号', async () => {
  const hub = new SessionEventHub({ replayLimit: 2 })
  for (let i = 0; i < 5; i += 1) hub.publish('s1', text(String(i), i))

  const received = await take(hub.subscribe('s1', { afterSeq: 0 }).events, 3)
  assert.equal(received[0]?.kind, 'raw', '游标之后的事件已经被丢掉，必须如实报缺口')
  assert.deepEqual(
    received[0]?.kind === 'raw' ? received[0].payload : undefined,
    { missingFromSeq: 1, missingToSeq: 2 },
  )
})

test('F002-CODE-014：没有缺口时不得插入缺口信号（不制造噪声）', async () => {
  const hub = new SessionEventHub({ replayLimit: 8 })
  hub.publish('s1', text('a', 1))
  hub.publish('s1', text('b', 2))
  const received = await take(hub.subscribe('s1').events, 2)
  assert.deepEqual(received.map(e => e.kind), ['text', 'text'])
})

/**
 * F002-CODE-019 / 020 / 023（检视 Round 3）——回放机制自己引入的三个洞。
 *
 * 019 最讽刺：seq 是为了「不静默丢事件」才引入的，但 `forget()` 把计数器一起删了，
 * 同一个 sessionId 重建后 seq 从 0 重来，持旧游标的消费方**收到的是空**。
 */
test('F002-CODE-019：会话重建后 seq 不得回退（旧游标不能静默失效）', async () => {
  const hub = new SessionEventHub()
  hub.publish('s1', text('a', 1))
  hub.publish('s1', text('b', 2))
  const before = await take(hub.subscribe('s1').events, 2)
  const cursor = before[before.length - 1]?.seq as number
  assert.equal(cursor, 1)

  hub.forget('s1')          // release
  hub.open('s1')            // 同一个 sessionId 被重新 start
  hub.publish('s1', text('c', 3))

  const resumed = await take(hub.subscribe('s1', { afterSeq: cursor }).events, 1)
  assert.equal(resumed.length, 1, '持旧游标的消费方必须能收到重建后的新事件')
  assert.equal(resumed[0]?.kind === 'text' ? resumed[0].delta : undefined, 'c')
  assert.ok((resumed[0]?.seq ?? -1) > cursor, `seq 必须继续往前，实收 ${String(resumed[0]?.seq)}`)
})

test('F002-CODE-020：release 之后到达的事件不得复活会话（缓冲不重建）', async () => {
  const hub = new SessionEventHub()
  hub.open('s1')
  hub.publish('s1', text('a', 1))
  hub.forget('s1')

  // 事件泵在 release 之后排空最后几条（status:exited 就是典型）
  hub.publish('s1', text('late', 2))

  const sub = hub.subscribe('s1')
  const nothing = await Promise.race([
    take(sub.events, 1),
    new Promise<'空'>(resolve => { setTimeout(() => { resolve('空') }, 30) }),
  ])
  sub.close()
  assert.equal(nothing, '空', '已释放的会话不得因为迟到事件而重新长出回放缓冲')
})

test('F002-CODE-020：迟到事件仍然送给还在迭代的订阅者（不吞最后的终态）', async () => {
  const hub = new SessionEventHub()
  hub.open('s1')
  const sub = hub.subscribe('s1')
  const iterator = sub.events[Symbol.asyncIterator]()
  const pending = iterator.next()
  hub.forget('s1')
  hub.publish('s1', text('exited', 9))

  const received = await Promise.race([
    pending,
    new Promise<'超时'>(resolve => { setTimeout(() => { resolve('超时') }, 50) }),
  ])
  await iterator.return?.()
  assert.notEqual(received, '超时', '还在迭代的订阅者必须照常收到迟到事件')
})

test('F002-CODE-023：缺口信号带上它覆盖区间的末位 seq（消费方据此推进游标）', async () => {
  const hub = new SessionEventHub({ replayLimit: 2 })
  for (let i = 0; i < 5; i += 1) hub.publish('s1', text(String(i), i))

  const received = await take(hub.subscribe('s1').events, 3)
  const gap = received[0]
  assert.equal(gap?.kind, 'raw')
  assert.equal(gap?.seq, 2, '缺口覆盖 seq 0..2，游标推进到 2 才能接上后面的 3')
  assert.deepEqual(
    gap?.kind === 'raw' ? gap.payload : undefined,
    { missingFromSeq: 0, missingToSeq: 2 },
  )
})
