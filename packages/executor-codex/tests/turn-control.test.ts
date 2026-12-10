/**
 * T017 / FR-007 / US-002 / AC-006 —— 引导追加（`turn/steer`）与停止（`turn/interrupt`），
 * 以及「排队追加不可用」的能力位与原因。
 *
 * 负例门（spec §5 不变量 5）：没有在飞轮次时 `steer` 必须**立即结构化拒绝**，且适配器内部
 * **不得缓存**这条消息——拒绝后它不能出现在任何后续帧里。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { ExecutorServiceError } from '@qiaozhi/orkest-contracts'

import { userInput } from '../src/frames.ts'
import { createCodexAdapter } from '../src/index.ts'
import { EventCollector, FakeRunner, onlineDetection, sleep } from './support.ts'

/** 起一个会话并把首轮推进到 running（真实时序里 `turn/started` 通知先于/后于应答到达都合法）。 */
async function openRunning(): Promise<{
  runner: FakeRunner
  adapter: ReturnType<typeof createCodexAdapter>
  session: Awaited<ReturnType<ReturnType<typeof createCodexAdapter>['open']>>
  collector: EventCollector
  threadId: string
  turnId: string
}> {
  const runner = new FakeRunner()
  const adapter = createCodexAdapter({ runner })
  const session = await adapter.open({ executionId: 'exec-turn', workspace: '/tmp/ws', prompt: '第一轮' })
  const collector = new EventCollector(session)
  const server = runner.last
  const threadId = session.sessionRef.sessionId
  const turnId = server.activeTurnId as string
  server.notify('turn/started', { threadId, turn: { id: turnId, status: 'inProgress', items: [] } })
  await collector.waitForState('running')
  return { runner, adapter, session, collector, threadId, turnId }
}

test('T017 / FR-007：turn/steer 必须带 expectedTurnId（缺了假 server 回参数错误，本用例变红）', async () => {
  const { runner, session, threadId, turnId } = await openRunning()
  const server = runner.last

  await session.steer('改成只回 PONG')

  const frame = server.lastFrame('turn/steer')
  assert.ok(frame !== undefined, '必须发出 turn/steer')
  assert.equal(frame.params?.threadId, threadId)
  assert.equal(frame.params?.expectedTurnId, turnId, 'codex 的 turn/steer 必须带 expectedTurnId')
  assert.deepEqual(frame.params?.input, userInput('改成只回 PONG'))
  assert.deepEqual(server.steers, [{ threadId, expectedTurnId: turnId, input: userInput('改成只回 PONG') }])
  assert.deepEqual(server.violations, [], 'steer 不得违规（缺 expectedTurnId 会被记进 violations）')

  await session.dispose()
})

test('T017 / FR-007 / AC-006：无在飞轮次时 steer 立即结构化拒绝，且内部不缓存', async () => {
  const { runner, session, collector, threadId, turnId } = await openRunning()
  const server = runner.last

  server.notify('turn/completed', { threadId, turn: { id: turnId, status: 'completed', items: [] } })
  await collector.waitForState('idle')

  const writesBefore = server.raw.length
  await assert.rejects(
    () => session.steer('这条不该被缓存'),
    (error: unknown) => {
      assert.ok(error instanceof ExecutorServiceError, `拒绝必须是结构化错误，实收 ${String(error)}`)
      assert.equal(error.code, 'not_deliverable')
      assert.match(error.message, /没有在飞轮次|expectedTurnId/u)
      return true
    },
  )
  assert.equal(server.raw.length, writesBefore, '拒绝不得写任何帧')
  assert.equal(session.inFlightDeliveries ?? 0, 0, '拒绝之后不得留下在途/待发投递')

  await sleep(20)
  assert.equal(server.raw.length, writesBefore, '拒绝之后也不得延迟补发')

  // 新起一轮并跑完：被拒的消息不得从任何隐藏队列里漏出来。
  await session.continue('第二轮')
  const secondTurnId = server.activeTurnId as string
  server.notify('turn/started', { threadId, turn: { id: secondTurnId, status: 'inProgress', items: [] } })
  server.notify('item/agentMessage/delta', { threadId, turnId: secondTurnId, itemId: 'msg-2', delta: 'ok' })
  server.notify('turn/completed', { threadId, turn: { id: secondTurnId, status: 'completed', items: [] } })
  await collector.waitFor(event => event.kind === 'text', 2000, '第二轮的 text')

  assert.equal(
    server.raw.some(line => line.includes('这条不该被缓存')),
    false,
    '被拒的消息不得出现在任何后续帧里（适配器不缓存待投递消息）',
  )

  await session.dispose()
})

test('T017 / FR-007：一轮在飞时再起一轮以 session_busy 拒绝（不并发第二个轮次）', async () => {
  const { session } = await openRunning()

  await assert.rejects(
    () => session.continue('插队'),
    (error: unknown) => {
      assert.ok(error instanceof ExecutorServiceError)
      assert.equal(error.code, 'session_busy')
      return true
    },
  )

  await session.dispose()
})

test('T017 / FR-007 / AC-006：stop 发 turn/interrupt，事件流给出停止终态', async () => {
  const { runner, session, collector, threadId, turnId } = await openRunning()
  const server = runner.last

  await session.stop()

  const frame = server.lastFrame('turn/interrupt')
  assert.ok(frame !== undefined, '必须发出 turn/interrupt')
  assert.deepEqual(frame.params, { threadId, turnId })
  assert.deepEqual(server.interrupts, [{ threadId, turnId }])

  // 权威终态由 CLI 给出：interrupted 的 turn/completed → status: stopped
  server.notify('turn/completed', { threadId, turn: { id: turnId, status: 'interrupted', items: [] } })
  await collector.waitForState('stopped')
  assert.equal(collector.events.some(event => event.kind === 'turn_completed'), true, '停止也要有轮次终态事件')

  await session.dispose()
})

test('T017 / FR-007：stop 在无在飞轮次时结构化拒绝（不假装成功）', async () => {
  const { runner, session, collector, threadId, turnId } = await openRunning()
  const server = runner.last
  server.notify('turn/completed', { threadId, turn: { id: turnId, status: 'completed', items: [] } })
  await collector.waitForState('idle')
  const writesBefore = server.raw.length

  await assert.rejects(
    () => session.stop(),
    (error: unknown) => {
      assert.ok(error instanceof ExecutorServiceError)
      assert.equal(error.code, 'not_deliverable')
      return true
    },
  )
  assert.equal(server.raw.length, writesBefore, '无轮次可停时不得写帧')

  await session.dispose()
})

test('T017 / FR-007：probe 报 queue_followup=false 且原因可读，steer_followup=true', async () => {
  const runner = new FakeRunner()
  const adapter = createCodexAdapter({ runner })

  const probe = await adapter.probe()

  assert.equal(probe.state, 'online')
  assert.equal(probe.capabilities.queue_followup, false, 'codex app-server 无入队方法')
  assert.equal(probe.capabilities.steer_followup, true)
  assert.equal(probe.capabilities.stop, true)
  const reason = probe.reasons.queue_followup ?? ''
  assert.match(reason, /turn\/steer|入队/u, `queue_followup 的原因必须可读，实收：${JSON.stringify(reason)}`)
})

/**
 * T103 真机竞态（2026-09-20 实测）：`turn/start` 已返回 turnId，app-server 却要到自己发出
 * `turn/started` 之后才认这个轮次「活动」；窗口内 interrupt 回
 * `-32600 no active turn to interrupt`。用户刚派完工就点停止正好落在这里。
 */
const TURN_NOT_ACTIVE = 'no active turn to interrupt'

test('T103 / FR-007 / AC-006：轮次尚未就绪时 stop 重试到可中断，而不是把竞态甩给用户', async () => {
  let failures = 2
  const runner = new FakeRunner(onlineDetection(), server => {
    server.handlers.set('turn/interrupt', (params: Record<string, unknown>) => {
      if (failures > 0) {
        failures -= 1
        throw new Error(TURN_NOT_ACTIVE)
      }
      server.interrupts.push(params)
      return {}
    })
  })
  const adapter = createCodexAdapter({ runner })
  const session = await adapter.open({ executionId: 'exec-stop-race', workspace: '/tmp/ws', prompt: '第一轮' })
  const collector = new EventCollector(session)
  const server = runner.last
  const threadId = session.sessionRef.sessionId
  const turnId = server.activeTurnId as string
  server.notify('turn/started', { threadId, turn: { id: turnId, status: 'inProgress', items: [] } })
  await collector.waitForState('running')

  await session.stop()

  assert.equal(failures, 0, '两次竞态应答都要被吃掉（否则测的不是重试）')
  assert.deepEqual(server.interrupts, [{ threadId, turnId }], '重试成功后必须真的中断了这一轮')

  server.notify('turn/completed', { threadId, turn: { id: turnId, status: 'interrupted', items: [] } })
  await collector.waitForState('stopped')

  await session.dispose()
})

test('T103 / FR-007：重试期间轮次自己结束 → stop 不报错（终态已由事件流给出）', async () => {
  const runner = new FakeRunner(onlineDetection(), server => {
    server.handlers.set('turn/interrupt', () => { throw new Error(TURN_NOT_ACTIVE) })
  })
  const adapter = createCodexAdapter({ runner })
  const session = await adapter.open({ executionId: 'exec-stop-late', workspace: '/tmp/ws', prompt: '第一轮' })
  const collector = new EventCollector(session)
  const server = runner.last
  const threadId = session.sessionRef.sessionId
  const turnId = server.activeTurnId as string
  server.notify('turn/started', { threadId, turn: { id: turnId, status: 'inProgress', items: [] } })
  await collector.waitForState('running')

  const stopping = session.stop()
  server.notify('turn/completed', { threadId, turn: { id: turnId, status: 'completed', items: [] } })
  await collector.waitForState('idle')

  await stopping // 轮次已经没有了：没有可停的对象，不该再抛错

  await session.dispose()
})

test('T103 / FR-007：竞态预算耗尽 → 结构化拒绝并写明原因（不静默吞掉）', async () => {
  const runner = new FakeRunner(onlineDetection(), server => {
    server.handlers.set('turn/interrupt', () => { throw new Error(TURN_NOT_ACTIVE) })
  })
  // 注入时钟：第一次失败后 now 已越过预算，用例不必真等 3 秒。
  let clock = 0
  const adapter = createCodexAdapter({ runner, now: () => { clock += 10_000; return clock } })
  const session = await adapter.open({ executionId: 'exec-stop-budget', workspace: '/tmp/ws', prompt: '第一轮' })
  const collector = new EventCollector(session)
  const server = runner.last
  const threadId = session.sessionRef.sessionId
  const turnId = server.activeTurnId as string
  server.notify('turn/started', { threadId, turn: { id: turnId, status: 'inProgress', items: [] } })
  await collector.waitForState('running')

  await assert.rejects(
    () => session.stop(),
    (error: unknown) => {
      assert.ok(error instanceof ExecutorServiceError, `必须是结构化错误，实收 ${String(error)}`)
      assert.equal(error.code, 'not_deliverable')
      assert.match(error.message, /未进入可中断状态|no active turn/u)
      return true
    },
  )

  await session.dispose()
})

/**
 * F002-CODE-004（检视 Round 1）的适配器侧：codex 的 `turn/start` 原生支持按次覆盖
 * 模型 / 深度（能力位 per_turn_model / per_turn_effort 为 true），续派时必须真的下发。
 */
test('F002-CODE-004：continue 的按轮模型 / 深度真的下发到 turn/start', async () => {
  const { runner, session, collector, threadId, turnId } = await openRunning()
  const server = runner.last
  server.notify('turn/completed', { threadId, turn: { id: turnId, status: 'completed', items: [] } })
  await collector.waitForState('idle')

  await session.continue('第二轮', { model: 'gpt-5.6-terra', effort: 'xhigh' })

  const frame = server.lastFrame('turn/start')
  assert.ok(frame !== undefined)
  assert.equal(frame.params?.model, 'gpt-5.6-terra', '按轮模型必须下发，不能被默认值顶掉')
  assert.equal(frame.params?.effort, 'xhigh', '按轮深度必须下发')

  await session.dispose()
})
