/**
 * T015 / IR-001 — 执行器注册表与执行入口服务。
 *
 * 断言的都是**可观测契约**：受理回执的形状、幂等、能力合并、结构化拒绝、
 * 事件订阅与只读存活探测。这些正是 F003 会依赖的全部入口。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  ExecutorServiceError,
  capabilityBits,
  type AdapterProbe,
  type ExecutorEvent,
} from '@qiaozhi/orkest-contracts'

import {
  descriptor,
  fakeAdapter,
  fakePersistence,
  makeRegistry,
} from './support/registry-harness.ts'

test('IR-001：start 返回受理回执（两个字段），注册一个合规 agent，并落所有权记录', async () => {
  const { registry, adapter, store, registered, created } = makeRegistry()
  const accepted = await registry.start({ executorId: 'codex', workspace: '/tmp/ws', prompt: '跑一轮' })
  assert.deepEqual(Object.keys(accepted).sort(), ['executionId', 'sessionId'])
  assert.equal(registered.length, 1, '必须注册且只注册一个 agent')
  assert.equal(created[0]?.options?.meta?.cwd, '/tmp/ws', '会话必须带工作目录')
  assert.equal(adapter.opened.length, 1)
  // F014 T014：共享层给每次拉起带一个 128 位随机成员标记（只在 env 里这一项），其余入参逐字比对。
  const { env, ...opened } = adapter.opened[0] as { env?: Record<string, string> }
  assert.match(env?.['ORKEST_MEMBER_MARK'] ?? '', /^[0-9a-f]{32}$/)
  assert.deepEqual(Object.keys(env ?? {}), ['ORKEST_MEMBER_MARK'])
  assert.deepEqual(opened, {
    executionId: accepted.executionId,
    workspace: '/tmp/ws',
    prompt: '跑一轮',
    // F018 IR-004：共享层总是把档位带给适配器（请求未给即 standard）。
    approvalTier: 'standard',
  })
  const record = store.records.get(accepted.sessionId)
  assert.equal(record?.state, 'registered')
  assert.equal(record?.runtimeId, 'local')
  assert.equal(record?.executorId, 'codex')
  assert.ok(!('comboSnapshot' in (record ?? {})), 'OwnedSession 不得存组合快照（DQ-002）')
  assert.equal(record?.cliSessionId, 'thread-1', 'CLI 侧会话 id 必须随受理落库（重启接管 resume 的唯一来源）')
})

test('FR-006 / NFR-002：start 必须给会话绑持久化句柄，release 时 flush + close', async () => {
  const persistence = fakePersistence()
  const { registry, created, store } = makeRegistry(fakeAdapter(), persistence)
  const accepted = await registry.start({ executorId: 'codex', workspace: '/tmp/ws', prompt: 'x' })
  // dsh 只给 agent-loop 自己的会话建句柄；不自己 create，会话永不落盘，接管无从谈起。
  assert.equal(persistence.creates.length, 1, '必须为执行器创建的会话建持久化句柄')
  assert.deepEqual(persistence.creates[0], { id: accepted.sessionId, version: 1, cwd: '/tmp/ws' }, 'create 必须收到会话 header')
  assert.equal(persistence.appended.length, 1, 'create 之前的 seed 事件必须回填进句柄')
  assert.equal(persistence.appended[0]?.length, 3, '回填的是会话已有的前缀（实测不做会 seq mismatch）')
  assert.ok(created.length === 1)
  assert.equal(store.records.get(accepted.sessionId)?.state, 'registered')

  await registry.release(accepted.sessionId)
  assert.equal(persistence.flushes, 1, 'release 必须先 flush（否则最后一批事件丢掉）')
  assert.equal(persistence.closes, 1, 'release 必须关闭句柄（否则写所有权不放）')
})

test('FR-006 负例：持久化建句柄失败时拒绝启动，且不留半个会话', async () => {
  const persistence = fakePersistence({ failCreate: new Error('backend unavailable') })
  const { registry, registered } = makeRegistry(fakeAdapter(), persistence)
  await assert.rejects(
    () => registry.start({ executorId: 'codex', workspace: '/tmp/ws', prompt: 'x' }),
    (error: unknown) => {
      assert.ok(error instanceof ExecutorServiceError)
      assert.match(error.message, /无法落盘/u)
      assert.match(error.message, /backend unavailable/u, '原始原因不得被吞')
      return true
    },
  )
  assert.equal(registered.length, 0, '失败必须发生在注册 agent 之前')
})

test('FR-006 降级：没有 sessionPersistence 时仍可执行，但必须留可读告警', async () => {
  const { registry, logs } = makeRegistry(fakeAdapter())
  await registry.start({ executorId: 'codex', workspace: '/tmp/ws', prompt: 'x' })
  assert.ok(logs.some(message => /没有 sessionPersistence/u.test(message)), '能力缺失不得静默')
})

test('IR-001：同一 idempotencyKey 的重复 start 返回同一回执，且不起第二个进程', async () => {
  const { registry, adapter } = makeRegistry()
  const first = await registry.start({ executorId: 'codex', workspace: '/tmp/ws', prompt: 'x', idempotencyKey: 'k1' })
  const second = await registry.start({ executorId: 'codex', workspace: '/tmp/ws', prompt: 'x', idempotencyKey: 'k1' })
  assert.deepEqual(second, first)
  assert.equal(adapter.opened.length, 1, '重复 start 不得再拉起进程')
})

test('TR-003：适配器失败按稳定分类抛出（缺二进制不得退化成 protocol）', async () => {
  const adapter = fakeAdapter({ openThrows: new ExecutorServiceError({ code: 'missing_binary', message: 'codex CLI 未找到' }) })
  const { registry } = makeRegistry(adapter)
  await assert.rejects(
    () => registry.start({ executorId: 'codex', workspace: '/tmp/ws', prompt: 'x' }),
    (error: unknown) => {
      assert.ok(error instanceof ExecutorServiceError)
      assert.equal(error.code, 'missing_binary')
      assert.match(error.message, /未找到/u)
      return true
    },
  )
})

test('FR-001 / AC-003：list 返回声明 × 探测合并后的能力，且可序列化', async () => {
  const adapter = fakeAdapter({
    probe: {
      executorId: 'codex',
      state: 'online',
      capabilities: { queue_followup: false, approvals_active: false },
      reasons: { approvals_active: '本机配置使工具直接执行' },
      observedAt: 5,
    },
  })
  const { registry } = makeRegistry(adapter)
  // 声明里 queue_followup 为 false、approvals 未声明；探测把 approvals_active 明确置 false。
  const listed = await registry.list()
  assert.equal(listed.length, 1)
  assert.equal(listed[0]?.capabilities.bits.stop, true, '未探测的位退回声明值')
  assert.equal(listed[0]?.capabilities.bits.approvals_active, false)
  assert.equal(registry.capability('codex', 'steer_followup'), true)
  assert.equal(registry.capability('nope', 'stop'), undefined)
  assert.deepEqual(JSON.parse(JSON.stringify(listed)), JSON.parse(JSON.stringify(listed)))
  const firstListing = listed[0]
  assert.ok(firstListing)
  assert.equal(typeof (firstListing.capabilities as unknown as { resolve?: unknown }).resolve, 'undefined', '不得把函数带进服务返回')
})

test('AC-003：start 必须等首次探测落定，否则会把可用适配器误判成不支持', async () => {
  // 声明位全是 false，探测（异步一 tick 后才返回）说 steer_followup 成立。
  const adapter = fakeAdapter({ descriptor: descriptor({ capabilities: capabilityBits({}) }) })
  const slowProbe = async (): Promise<AdapterProbe> => {
    // 探测故意晚一 tick 落地：start 若不等待，就会拿到全 false 的声明位。
    await new Promise(resolve => setTimeout(resolve, 5))
    return { executorId: 'codex', state: 'online', capabilities: { steer_followup: true }, reasons: {}, observedAt: 1 }
  }
  const withSlowProbe: typeof adapter = Object.assign(Object.create(Object.getPrototypeOf(adapter) as object) as typeof adapter, adapter, { probe: slowProbe })
  const { registry } = makeRegistry(withSlowProbe)
  const accepted = await registry.start({ executorId: 'codex', workspace: '/tmp/ws', prompt: 'x' })
  adapter.session.emit({ kind: 'status', state: 'running', at: 1, elapsedMs: 1 })
  await new Promise(resolve => setTimeout(resolve, 5))
  assert.equal(registry.capability('codex', 'steer_followup'), true, '探测值必须覆盖声明值')
  await assert.doesNotReject(() => registry.steer({ sessionId: accepted.sessionId, message: '引导' }))
})

test('IR-001：对未知会话的操作以结构化原因拒绝', async () => {
  const { registry } = makeRegistry()
  for (const call of [
    () => registry.continue({ sessionId: 'nope', prompt: 'x' }),
    () => registry.steer({ sessionId: 'nope', message: 'x' }),
    () => registry.stop({ sessionId: 'nope' }),
  ]) {
    await assert.rejects(call, (error: unknown) => {
      assert.ok(error instanceof ExecutorServiceError)
      assert.equal(error.code, 'unknown_session')
      return true
    })
  }
  await assert.rejects(
    () => registry.approve({ requestId: 'r-unknown', decision: 'allow' }),
    (error: unknown) => error instanceof ExecutorServiceError && error.code === 'not_deliverable',
  )
})

test('FR-008 / IR-001：审批请求登记后可由 approve 路由回适配器，且只能应答一次', async () => {
  const { registry, adapter } = makeRegistry()
  const accepted = await registry.start({ executorId: 'codex', workspace: '/tmp/ws', prompt: 'x' })
  adapter.session.emit({ kind: 'approval_request', requestId: 'r1', approvalKind: 'command_execution', detail: {}, at: 1, elapsedMs: 1 })
  await new Promise(resolve => setTimeout(resolve, 5))
  await registry.approve({ requestId: 'r1', decision: 'allow' })
  assert.deepEqual(adapter.session.approvals, [{ requestId: 'r1', decision: 'allow' }])
  await assert.rejects(
    () => registry.approve({ requestId: 'r1', decision: 'allow' }),
    (error: unknown) => error instanceof ExecutorServiceError && error.code === 'not_deliverable',
  )
  assert.ok(accepted.sessionId.length > 0)
})

test('IR-001：events(sessionId) 把事件推给订阅者，并打上会话内 seq', async () => {
  const { registry } = makeRegistry()
  const accepted = await registry.start({ executorId: 'codex', workspace: '/tmp/ws', prompt: 'x' })
  const iterator = registry.events(accepted.sessionId)[Symbol.asyncIterator]()
  const first = iterator.next()
  await new Promise(resolve => setTimeout(resolve, 5))
  const event: ExecutorEvent = { kind: 'text', delta: 'hi', at: 1, elapsedMs: 2 }
  registry.handleEvent(accepted.sessionId, event)
  const received = await first
  // seq 由广播分配（消费方按 sessionId + seq 去重，F002-CODE-014）
  assert.deepEqual(received.value, { ...event, seq: (received.value as ExecutorEvent).seq })
  assert.equal(typeof (received.value as ExecutorEvent).seq, 'number')
  await iterator.return?.()
})

test('IR-001：sessionAlive 是只读探测（不写所有权），release 后为 false', async () => {
  const { registry, store } = makeRegistry()
  const accepted = await registry.start({ executorId: 'codex', workspace: '/tmp/ws', prompt: 'x' })
  const upsertsBefore = store.upserts
  assert.equal(await registry.sessionAlive(accepted.sessionId), true)
  assert.equal(store.upserts, upsertsBefore, 'sessionAlive 不得写存储（也不得抢写所有权）')
  await registry.release(accepted.sessionId)
  assert.equal(await registry.sessionAlive(accepted.sessionId), false)
})

test('IR-001：CLI 进程退出后 sessionAlive 必须转 false（可达性 ≠ 登记过）', async () => {
  const { registry, adapter } = makeRegistry()
  const accepted = await registry.start({ executorId: 'codex', workspace: '/tmp/ws', prompt: 'x' })
  assert.equal(await registry.sessionAlive(accepted.sessionId), true)
  adapter.session.emit({ kind: 'status', state: 'exited', at: 1, elapsedMs: 1 })
  await new Promise(resolve => setTimeout(resolve, 5))
  assert.equal(await registry.sessionAlive(accepted.sessionId), false, '进程已退出不得仍报可达（F003 会据此决定 unknown）')
})

test('IR-001：continue / steer 把消息投给适配器（引导与续派语义分开）', async () => {
  const { registry, adapter } = makeRegistry()
  const accepted = await registry.start({ executorId: 'codex', workspace: '/tmp/ws', prompt: '第一轮' })
  adapter.session.emit({ kind: 'status', state: 'running', at: 1, elapsedMs: 1 })
  await new Promise(resolve => setTimeout(resolve, 5))
  await registry.steer({ sessionId: accepted.sessionId, message: '改一下' })
  await registry.continue({ sessionId: accepted.sessionId, prompt: '第二轮' })
  await new Promise(resolve => setTimeout(resolve, 5))
  assert.deepEqual(adapter.session.steers, ['改一下'])
  assert.deepEqual(adapter.session.prompts, ['第二轮'])
})

test('契约：ExecutorServiceError 可转成可序列化拒绝（跨进程返回不带 Error 原型）', () => {
  const error = new ExecutorServiceError({ code: 'not_deliverable', message: '当前轮次不可引导', details: { requestId: 'r1' } })
  assert.deepEqual(error.toRejection(), {
    code: 'not_deliverable',
    message: '当前轮次不可引导',
    details: { requestId: 'r1' },
  })
  assert.equal(error.message, '当前轮次不可引导')
})
