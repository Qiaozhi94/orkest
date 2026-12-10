/**
 * T014 / TR-001 / TR-002 / TR-003 / AC-009 — 遥测。
 *
 * 三条硬要求：
 * 1. JSONL 与内存事件**一一对应**（同 F001 的统一流断言口径）；
 * 2. 首响分段按 PRD §3.4 的**执行器层**口径可得（派工 → 拉起 → 就绪 → 首个可见）；
 * 3. 降级样本（额度 / 登录失效等环境失败）**不进健康基线**。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { executorFailure, stampEvent, type ExecutorEvent } from '@qiaozhi/orkest-contracts'

import { ExecutorTelemetry, assertExecutorEvent } from '../src/telemetry.ts'

/** 假时钟：显式推进，避免测试依赖真实时间。 */
function clock(start = 1_000): { now: () => number; advance: (ms: number) => void } {
  let value = start
  return { now: () => value, advance: (ms: number) => { value += ms } }
}

function make(now: () => number): { telemetry: ExecutorTelemetry; lines: string[] } {
  const lines: string[] = []
  const telemetry = new ExecutorTelemetry({
    executionId: 'exec-1',
    sessionId: 'session-1',
    executorId: 'codex',
    now,
    sink: line => { lines.push(line) },
  })
  return { telemetry, lines }
}

const event = (kind: ExecutorEvent['kind'], elapsedMs: number): ExecutorEvent => {
  switch (kind) {
    case 'status': return stampEvent({ kind: 'status', state: 'running' }, 1, elapsedMs)
    case 'text': return stampEvent({ kind: 'text', delta: 'hi' }, 1, elapsedMs)
    case 'raw': return stampEvent({ kind: 'raw', sourceType: 'x', payload: null }, 1, elapsedMs)
    case 'turn_completed': return stampEvent({ kind: 'turn_completed' }, 1, elapsedMs)
    default: throw new Error(`未覆盖的 kind: ${kind}`)
  }
}

test('TR-001：JSONL 与内存事件一一对应（seq 连续、逐条可回放）', () => {
  const time = clock()
  const { telemetry, lines } = make(time.now)
  const events = [event('status', 1), event('text', 2), event('text', 3), event('turn_completed', 4)]
  for (const item of events) telemetry.record(item)

  assert.equal(telemetry.observed.length, events.length)
  assert.equal(telemetry.jsonl.length, events.length, 'JSONL 行数必须等于事件数')
  assert.equal(lines.length, events.length, '落点也必须恰好收到同样多行')
  telemetry.jsonl.forEach((line, index) => {
    const parsed = JSON.parse(line) as { seq: number; payload: ExecutorEvent; sessionId: string; executionId: string }
    assert.equal(parsed.seq, index, 'seq 必须从 0 连续')
    assert.equal(parsed.sessionId, 'session-1')
    assert.equal(parsed.executionId, 'exec-1')
    assert.deepEqual(parsed.payload, events[index])
  })
})

test('TR-002：首响分段由时间标记推导，口径与 F001 一致（忽略 status / raw）', () => {
  const time = clock(10_000)
  const { telemetry } = make(time.now)
  telemetry.markDispatched()
  time.advance(40)
  telemetry.markSpawned()
  time.advance(200)
  telemetry.markReady()
  telemetry.record(stampEvent({ kind: 'status', state: 'running' }, 10_240, 240))
  telemetry.record(stampEvent({ kind: 'raw', sourceType: 'x', payload: null }, 10_245, 245))
  telemetry.record(stampEvent({ kind: 'text', delta: 'hi' }, 10_900, 900))

  const segments = telemetry.segments()
  assert.equal(segments.dispatchToSpawnMs, 40)
  assert.equal(segments.spawnToReadyMs, 200)
  assert.equal(segments.readyToFirstVisibleMs, 900 - 240, '首个可见事件必须是 text（跳过 status/raw）')
  assert.equal(segments.totalMs, 900)
  assert.equal(segments.degraded, false)
})

test('TR-002：额度 / 登录失效样本是降级样本，不进健康基线', () => {
  const time = clock()
  const { telemetry } = make(time.now)
  telemetry.recordFailure(executorFailure({ class: 'rate_limited', message: 'quota exhausted' }))
  telemetry.record(event('status', 5))
  assert.equal(telemetry.degraded, true)
  assert.equal(telemetry.healthSample(), undefined, '降级样本不得产出健康基线样本')
  assert.match(telemetry.segments().degradedReason ?? '', /rate_limited/u)

  const loggedIn = make(time.now).telemetry
  loggedIn.recordFailure(executorFailure({ class: 'not_signed_in', message: 'not logged in' }))
  assert.equal(loggedIn.healthSample(), undefined)

  const protocol = make(time.now).telemetry
  protocol.recordFailure(executorFailure({ class: 'protocol', message: 'bad frame' }))
  assert.notEqual(protocol.healthSample(), undefined, '协议错误不是环境失败，仍可入基线')
  assert.equal(protocol.healthSample()?.executionId, 'exec-1')
})

test('TR-003：失败分类进遥测，且未分类异常落 protocol 并保留原文', () => {
  const time = clock()
  const { telemetry, lines } = make(time.now)
  telemetry.recordFailure(executorFailure(new Error('unexpected frame: 0x1f')))
  assert.equal(telemetry.failureClass, 'protocol')
  const parsed = JSON.parse(lines[0] ?? '{}') as { kind: string; payload: { class: string; message: string } }
  assert.equal(parsed.kind, 'failure')
  assert.equal(parsed.payload.class, 'protocol')
  assert.match(parsed.payload.message, /unexpected frame: 0x1f/u)
  assert.equal(telemetry.jsonl.length, 0, '失败行不计入事件对照（JSONL 事件行仍与内存事件一一对应）')
})

test('TR-001：非统一流事件必须当场判红（适配器自检）', () => {
  assert.throws(() => assertExecutorEvent({ type: 'item.started' }, 'codex 适配器'), /非统一流事件/u)
  assert.doesNotThrow(() => assertExecutorEvent(event('text', 1), 'codex 适配器'))
})

/**
 * F002-CODE-009（检视 Round 1 提出、Round 2 复核未通过）：分段必须落在**同一个绝对
 * 时间原点**上。
 *
 * Round 1 的修法把事件自报的 `elapsedMs` 直接当成「距派工的偏移」，但它的 0 点是
 * **适配器受理**那一刻，比 registry 派工晚（要先探测能力、建会话、绑持久化句柄）。
 * 检视穿刺：dispatch → spawn 真实 100ms，`segments()` 只报 10ms —— 首响基线整体偏小。
 * 正确做法是全部用事件自带的绝对时刻 `at`，与派工时刻同一把尺。
 */
test('TR-002 / F002-CODE-009：分段以事件绝对时刻为准，dispatch 原点是 registry 派工那一刻', () => {
  const dispatchedAt = 10_000
  const time = clock(dispatchedAt)
  const { telemetry } = make(time.now)
  telemetry.markDispatched()
  // 适配器在派工 90ms 后才受理，于是它自报的 elapsedMs 以 10_090 为 0 点
  const acceptedAt = dispatchedAt + 90
  telemetry.record(stampEvent({ kind: 'status', state: 'starting' }, acceptedAt + 10, 10))
  telemetry.record(stampEvent({ kind: 'status', state: 'ready' }, acceptedAt + 60, 60))
  telemetry.record(stampEvent({ kind: 'text', delta: 'hi' }, acceptedAt + 160, 160))

  const segments = telemetry.segments()
  assert.equal(segments.dispatchToSpawnMs, 100, '派工 → 拉起必须从 registry 派工那一刻算起')
  assert.equal(segments.spawnToReadyMs, 50)
  assert.equal(segments.readyToFirstVisibleMs, 100)
  assert.equal(segments.totalMs, 250, '总时长是「派工 → 首个可见」，不是「适配器受理 → 首个可见」')
  assert.equal(segments.degraded, false)
})

/**
 * F002-CODE-009（检视 Round 1）：分段原来混用两套时钟——`markSpawned/markReady` 记的是
 * **事件被排空那一刻的墙上时间**，首个可见事件用的却是适配器在**事件产生**时打的
 * `elapsedMs`。事件泵排空晚于事件产生（真实情况：消费方忙、事件排队），两者之差直接
 * 进了 `readyToFirstVisibleMs`，能算出负数，而样本仍被 `healthSample()` 当成健康样本
 * 写进首响基线。
 */
test('TR-002 / F002-CODE-009：事件延迟排空时分段仍以事件时间基准为准，且不产生负分段', () => {
  const time = clock(10_000)
  const { telemetry } = make(time.now)
  telemetry.markDispatched()
  // 适配器在绝对时刻 10_010 拉起、10_020 就绪、10_030 出首个可见事件，
  // 但事件泵到 10_100 才排空它们——排空时刻不得进入分段。
  time.advance(100)
  telemetry.record(stampEvent({ kind: 'status', state: 'starting' }, 10_010, 10))
  telemetry.record(stampEvent({ kind: 'status', state: 'ready' }, 10_020, 20))
  telemetry.record(stampEvent({ kind: 'text', delta: 'hi' }, 10_030, 30))

  const segments = telemetry.segments()
  assert.equal(segments.dispatchToSpawnMs, 10, '拉起段必须取事件自报的 elapsedMs，不是排空时刻')
  assert.equal(segments.spawnToReadyMs, 10)
  assert.equal(segments.readyToFirstVisibleMs, 10, '就绪 → 首个可见必须为正且与事件基准一致')
  assert.equal(segments.totalMs, 30)
  assert.equal(segments.degraded, false)
  assert.notEqual(telemetry.healthSample(), undefined, '正常样本仍应入基线')
})

test('TR-002 / F002-CODE-009：时序倒挂的样本不得冒充健康基线（负分段必须被拒）', () => {
  const time = clock(10_000)
  const { telemetry } = make(time.now)
  telemetry.markDispatched()
  // 人为倒挂：就绪事件的绝对时刻晚于首个可见事件
  telemetry.record(stampEvent({ kind: 'status', state: 'starting' }, 10_010, 10))
  telemetry.record(stampEvent({ kind: 'status', state: 'ready' }, 10_200, 200))
  telemetry.record(stampEvent({ kind: 'text', delta: 'hi' }, 10_030, 30))

  const segments = telemetry.segments()
  assert.equal(segments.degraded, true, '时序倒挂必须标降级')
  assert.equal(segments.readyToFirstVisibleMs, undefined, '不得给出负分段')
  assert.equal(telemetry.healthSample(), undefined, '倒挂样本不得进健康基线')
  assert.match(segments.degradedReason ?? '', /时序|基准/u, '降级原因必须可读')
})

/**
 * F002-CODE-021（检视 Round 3）：一个会话里的**每一轮执行**都该有自己的遥测归属。
 *
 * 原来 agent 在 `adopt()` 时建一份遥测就一直用下去：续派拿到新的 executionId，JSONL 里
 * 却还写着首轮的 id；`markDispatched()` 又是 `??=`，续派那一轮的派工时刻直接被丢弃，
 * 于是它的首响分段永远是首轮的数字。
 */
test('TR-001 / F002-CODE-021：beginExecution 之后 JSONL 归属新 executionId', () => {
  const time = clock(1_000)
  const { telemetry, lines } = make(time.now)
  telemetry.markDispatched()
  telemetry.record(stampEvent({ kind: 'text', delta: '第一轮' }, 1_010, 10))

  telemetry.beginExecution('exec-2', 2_000)
  telemetry.record(stampEvent({ kind: 'text', delta: '第二轮' }, 2_050, 50))

  const owners = lines.map(line => (JSON.parse(line) as { executionId: string }).executionId)
  assert.deepEqual(owners, ['exec-1', 'exec-2'], '每条 JSONL 必须归属它所在轮次的 executionId')
})

test('TR-002 / F002-CODE-021：续派轮的首响分段按本轮的派工时刻算', () => {
  const time = clock(1_000)
  const { telemetry } = make(time.now)
  telemetry.markDispatched()
  telemetry.record(stampEvent({ kind: 'status', state: 'starting' }, 1_020, 20))
  telemetry.record(stampEvent({ kind: 'status', state: 'ready' }, 1_040, 40))
  telemetry.record(stampEvent({ kind: 'text', delta: '第一轮' }, 1_100, 100))
  assert.equal(telemetry.segments().totalMs, 100)

  // 第二轮：派工在 5_000，首个可见事件在 5_120 → 本轮首响是 120，不是 4_120
  telemetry.beginExecution('exec-2', 5_000)
  telemetry.record(stampEvent({ kind: 'text', delta: '第二轮' }, 5_120, 120))

  const segments = telemetry.segments()
  assert.equal(segments.totalMs, 120, '续派轮的首响必须按本轮派工算，不能沿用首轮的 0 点')
  assert.equal(segments.dispatchToSpawnMs, undefined, '本轮没有新的拉起事件（复用进程），该段应为空而不是沿用首轮')
  assert.equal(telemetry.healthSample()?.executionId, 'exec-2')
})

test('TR-002 / F002-CODE-023：注入的 error 事件带真实 elapsed（不是恒 0）', () => {
  const time = clock(1_000)
  const { telemetry } = make(time.now)
  telemetry.markDispatched()
  assert.equal(telemetry.elapsedAt(1_250), 250, 'elapsedAt 以本轮派工为 0 点')
  assert.equal(telemetry.elapsedAt(900), 0, '早于派工的时刻夹到 0，不给负数')
  telemetry.beginExecution('exec-2', 5_000)
  assert.equal(telemetry.elapsedAt(5_075), 75, '换轮之后以新一轮的派工为 0 点')
})
