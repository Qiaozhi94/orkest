/**
 * T021 / FR-007 / AC-006 —— 同轮注入式追加、不在运行中立即结构化拒绝（负例）、
 * `control_request{interrupt}` 停止与 `aborted_streaming` 终态、`queue_followup=false` 的原因。
 *
 * 全程离线：停止终态用 F001 实测的 `result{terminal_reason:"aborted_streaming"}` 帧复现，
 * 不跑真实 CLI。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { ExecutorServiceError } from '@qiaozhi/orkest-contracts'

import { startSession, tick, waitForRequest } from './support/harness.ts'
import { abortedResultFrame, resultFrame } from './support/frames.ts'

test('运行中 steer 立即写 stdin（同轮注入）：不新起进程、不新起轮次、不打断', async () => {
  const h = await startSession({ prompt: '先做任务一' })
  await h.waitFor(event => event.kind === 'status' && event.state === 'running')

  await h.session.steer('改做任务一（修订）')
  await tick()

  assert.deepEqual(h.userTexts(), ['先做任务一', '改做任务一（修订）'], '追加必须以 user 帧进当前轮')
  assert.equal(h.runner.spawnSpecs.length, 1, '同轮注入不得再起一个进程')
  const controls = h.stdinFrames().filter(frame => frame['type'] === 'control_request')
  assert.equal(controls.length, 1, '同轮注入不得夹带 interrupt 等控制请求')
  assert.ok(!h.hasKind('turn_completed'), '同轮注入不得产生第二个轮次终态')

  const statuses = h.events.filter(event => event.kind === 'status').map(event => event.state)
  assert.deepEqual(statuses, ['starting', 'ready', 'running'])
})

test('不在运行中 steer → 立即结构化拒绝（not_deliverable），不投递也不缓存', async () => {
  const h = await startSession({ prompt: '先做任务一' })
  await h.waitFor(event => event.kind === 'status' && event.state === 'running')
  await h.push(resultFrame())
  await h.waitKind('turn_completed')

  const writesBefore = h.process.writes.length
  await assert.rejects(
    h.session.steer('这条消息来得太晚'),
    (error: unknown) => {
      assert.ok(error instanceof ExecutorServiceError, `拒绝必须是结构化错误：${String(error)}`)
      assert.equal(error.code, 'not_deliverable')
      assert.match(error.message, /不缓存|未在运行|不在运行/)
      return true
    },
  )
  await tick()
  assert.equal(h.process.writes.length, writesBefore, '拒绝意味着什么都没写进 stdin')
  assert.deepEqual(h.userTexts(), ['先做任务一'], '被拒绝的消息不得出现在任何帧里')

  // 不缓存：下一轮开始时它也不该被顺带投递（内部缓存会让 inbox 恒空变成假话）。
  await h.session.continue('任务二')
  await tick()
  assert.deepEqual(h.userTexts(), ['先做任务一', '任务二'])
})

test('stop() 发 control_request{interrupt}，停止终态是 aborted_streaming', async () => {
  const h = await startSession({ prompt: '跑一个长任务' })
  await h.waitFor(event => event.kind === 'status' && event.state === 'running')

  await h.session.stop()
  const interrupt = await waitForRequest(h.process, 'interrupt')
  assert.equal((interrupt['request'] as { subtype?: string }).subtype, 'interrupt')

  await h.push(abortedResultFrame())
  const failure = await h.waitFor(event => event.kind === 'error')
  assert.equal(failure.kind === 'error' ? failure.code : undefined, 'aborted_streaming')

  const stopped = await h.waitFor(event => event.kind === 'status' && event.state === 'stopped')
  assert.equal(stopped.kind === 'status' ? stopped.state : undefined, 'stopped')
  const states = h.events.filter(event => event.kind === 'status').map(event => event.state)
  assert.deepEqual(states.slice(0, 4), ['starting', 'ready', 'running', 'stopped'])
  assert.ok(
    states.indexOf('stopped') > states.lastIndexOf('idle'),
    '停止终态不得被记成 idle',
  )
})

test('一轮在飞时 continue() → session_busy（同一会话同时只允许一轮）', async () => {
  const h = await startSession({ prompt: '任务一' })
  await h.waitFor(event => event.kind === 'status' && event.state === 'running')

  await assert.rejects(
    h.session.continue('任务二'),
    (error: unknown) => {
      assert.ok(error instanceof ExecutorServiceError)
      assert.equal(error.code, 'session_busy')
      return true
    },
  )
  await tick()
  assert.deepEqual(h.userTexts(), ['任务一'], '被拒的续派不得落进 stdin')
})

test('进程已退出时 stop() 结构化失败（不得静默成功）', async () => {
  const h = await startSession({ prompt: 'x' })
  h.process.simulateExit(1)
  await h.waitFor(event => event.kind === 'status' && event.state === 'exited')

  await assert.rejects(
    h.session.stop(),
    (error: unknown) => {
      assert.ok(error instanceof ExecutorServiceError)
      assert.equal(error.code, 'process_exit')
      return true
    },
  )
})

test('能力探测：queue_followup=false 且原因可读，steer_followup=true', async () => {
  const h = await startSession({ prompt: 'x' })
  const probe = await h.adapter.probe()

  assert.equal(probe.state, 'online')
  assert.equal(probe.capabilities.queue_followup, false)
  assert.equal(probe.capabilities.steer_followup, true)
  const reason = probe.reasons.queue_followup ?? ''
  assert.match(reason, /排/, '原因必须说明这是「不排队」而不是「没实现」')
  assert.match(reason, /同轮|注入/, '原因必须说明运行中写 stdin 的真实语义（同轮注入）')
})

/**
 * F002-CODE-008（检视 Round 1）的第二半：**顺序**也是判据。
 *
 * 共享层的会话映射器在第一个终态那一刻就关轮——`error` 先到、`status:stopped` 后到时，
 * 这一轮在 dsh 日志里被记成 `reason=error`（用户主动停止被记成故障）；先到 `turn_completed`
 * 更糟，会被记成 `completed`。停止的权威终态是 `stopped`，所以它必须排在前面。
 */
test('F002-CODE-008：停止时 status:stopped 必须先于 error 事件（否则日志把停止记成故障）', async () => {
  const h = await startSession({ prompt: '跑一个长任务' })
  await h.waitFor(event => event.kind === 'status' && event.state === 'running')

  await h.session.stop()
  await waitForRequest(h.process, 'interrupt')
  await h.push(abortedResultFrame())
  await h.waitFor(event => event.kind === 'status' && event.state === 'stopped')

  const kinds = h.events.map(event => (event.kind === 'status' ? `status:${event.state}` : event.kind))
  const stoppedAt = kinds.indexOf('status:stopped')
  const errorAt = kinds.indexOf('error')
  assert.ok(stoppedAt >= 0 && errorAt >= 0, `两个事件都要有，实收：${kinds.join(',')}`)
  assert.ok(stoppedAt < errorAt, `status:stopped 必须先于 error，实收：${kinds.join(',')}`)
  assert.equal(kinds.includes('turn_completed'), false, '被停止的轮次不得记一个「正常完成」')
})

/**
 * F002-CODE-004（检视 Round 1）的适配器侧：claude 的模型 / 深度只在**进程启动参数**里
 * 下发，同一进程内的追加轮次换不了。静默忽略会让调用方以为换了模型。
 */
test('F002-CODE-004：claude 对按轮模型 / 深度明确拒绝（不静默忽略）', async () => {
  const h = await startSession({ prompt: '第一轮' })
  await h.push(resultFrame())
  const writesBefore = h.process.writes.length

  await assert.rejects(
    () => h.session.continue('第二轮', { model: 'claude-opus-4-1' }),
    (error: unknown) => {
      assert.ok(error instanceof ExecutorServiceError, `必须是结构化错误，实收 ${String(error)}`)
      assert.equal(error.code, 'unsupported')
      assert.match(error.message, /新起一次执行|不支持按轮/u)
      return true
    },
  )
  assert.equal(h.process.writes.length, writesBefore, '拒绝意味着什么都没写进 stdin')

  // 不带覆盖仍然正常续派
  await h.session.continue('第二轮')
  assert.deepEqual(h.userTexts(), ['第一轮', '第二轮'])
})

/**
 * 能力位必须与 continue() 的真实行为一致：共享层只按 per_turn_model / per_turn_effort 决定是否把按轮覆盖交给适配器，
 * 声明 true 而 continue 抛 unsupported，调用方看到的就是「支持」却每次都失败。
 */
test('能力位如实：claude 不支持按轮换模型 / 深度 → 声明与探测都是 false，原因写明换档需新起执行', async () => {
  const h = await startSession({ prompt: 'x' })
  assert.equal(h.adapter.descriptor.capabilities.per_turn_model, false)
  assert.equal(h.adapter.descriptor.capabilities.per_turn_effort, false)
  const probe = await h.adapter.probe()
  assert.equal(probe.capabilities.per_turn_model, false)
  assert.equal(probe.capabilities.per_turn_effort, false)
  assert.match(probe.reasons.per_turn_model ?? '', /新起一次执行/u)
  assert.match(probe.reasons.per_turn_effort ?? '', /新起一次执行/u)
})
