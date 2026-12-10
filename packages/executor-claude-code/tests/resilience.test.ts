/**
 * 会话的异常路径：坏帧、启动期退出、停止不收尾。
 *
 * 共同判据：出事之后事件流必须带着原因走到 `exited`，会话不能停在一个「进程还活着、状态机却卡住」的半开状态。
 * 全程离线，异常由假进程注入。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { ExecutorServiceError } from '@qiaozhi/orkest-contracts'

import type { ExecutorEvent } from '@qiaozhi/orkest-contracts'

import { makeAdapter, makeRunner, startSession, tick, waitForRequest } from './support/harness.ts'
import { abortedResultFrame } from './support/frames.ts'

/** 起一个会话但不应答握手：用来复现「启动期」的异常。 */
async function openRaw(): Promise<{ events: ExecutorEvent[]; runner: ReturnType<typeof makeRunner> }> {
  const runner = makeRunner()
  const session = await makeAdapter(runner).open({ executionId: 'exec-raw', workspace: '/tmp/orkest-claude-work', prompt: '任务一' })
  const events: ExecutorEvent[] = []
  void (async () => {
    for await (const event of session.events) events.push(event)
  })()
  return { events, runner }
}

async function until(events: readonly ExecutorEvent[], predicate: (event: ExecutorEvent) => boolean): Promise<void> {
  const deadline = Date.now() + 2000
  while (!events.some(predicate)) {
    if (Date.now() > deadline) throw new Error(`等待超时：已收到 ${events.map(e => (e.kind === 'status' ? `status:${e.state}` : e.kind)).join(',')}`)
    await tick(5)
  }
}

test('坏帧（一行合法 JSON 的 null）→ 报 protocol 并结束进程，会话走到 exited 而不是永久 session_busy', async () => {
  const h = await startSession({ prompt: '任务一' })
  await h.waitFor(event => event.kind === 'status' && event.state === 'running')

  h.process.pushLine('null')

  const failure = await h.waitFor(event => event.kind === 'error')
  assert.equal(failure.kind === 'error' ? failure.code : undefined, 'protocol')
  await h.waitFor(event => event.kind === 'status' && event.state === 'exited')
  assert.equal(h.process.exited, true, '坏帧之后进程必须经终止路径结束，而不是留着一个读不了帧的活进程')

  await assert.rejects(h.session.continue('任务二'), (error: unknown) => {
    assert.ok(error instanceof ExecutorServiceError)
    assert.equal(error.code, 'process_exit', '状态必须随退出复位：不得再报 session_busy')
    return true
  })
})

test('启动期退出：失败事件先于 exited，带退出码与 stderr 尾部', async () => {
  const { events, runner } = await openRaw()
  const process = runner.process
  process.stderr.push('Error: Invalid API key · Please run /login')
  process.simulateExit(1)

  await until(events, event => event.kind === 'status' && event.state === 'exited')
  const kinds = events.map(event => (event.kind === 'status' ? `status:${event.state}` : event.kind))
  const errorAt = kinds.indexOf('error')
  assert.ok(errorAt >= 0 && errorAt < kinds.indexOf('status:exited'), `失败事件必须先于 exited，实收：${kinds.join(',')}`)
  const failure = events[errorAt]
  assert.ok(failure?.kind === 'error')
  assert.equal(failure.code, 'process_exit')
  assert.match(failure.message, /exit code 1/u)
  assert.match(failure.message, /Invalid API key/u, 'stderr 是启动期退出唯一的原因来源，必须进失败原因')
})

test('stderr 只留有界尾部：早先的行被挤掉，超长行截断', async () => {
  const { events, runner } = await openRaw()
  const process = runner.process
  process.stderr.push('最早的一行')
  for (let i = 0; i < 30; i += 1) process.stderr.push(`line-${String(i)}`)
  process.stderr.push(`x${'y'.repeat(2000)}`)
  process.simulateExit(1)

  await until(events, event => event.kind === 'error')
  const failure = events.find(event => event.kind === 'error')
  assert.ok(failure?.kind === 'error')
  assert.doesNotMatch(failure.message, /最早的一行/u)
  assert.match(failure.message, /line-29/u)
  assert.ok(failure.message.length < 2000, `失败原因必须有界，实际 ${String(failure.message.length)} 字`)
})

test('stop 后 CLI 不理 interrupt → 超时经终止路径结束进程，轮次落 stopped 终态', async () => {
  const h = await startSession({ prompt: '跑一个长任务', stopEscalationMs: 50 })
  await h.waitFor(event => event.kind === 'status' && event.state === 'running')

  await h.session.stop()
  await waitForRequest(h.process, 'interrupt')
  // 假 CLI 不回 result：轮次永远不会自己结束。

  await h.waitFor(event => event.kind === 'status' && event.state === 'exited')
  assert.equal(h.process.exited, true, '超时之后进程必须被结束，否则执行永久 running')
  const kinds = h.events.map(event => (event.kind === 'status' ? `status:${event.state}` : event.kind))
  const stoppedAt = kinds.indexOf('status:stopped')
  const errorAt = kinds.indexOf('error')
  assert.ok(stoppedAt >= 0 && stoppedAt < errorAt && errorAt < kinds.indexOf('status:exited'), `顺序应为 stopped → error → exited，实收：${kinds.join(',')}`)
  const failure = h.events[errorAt]
  assert.ok(failure?.kind === 'error')
  assert.equal(failure.code, 'process_exit')
  assert.match(failure.message, /interrupt/u)
  assert.equal(kinds.filter(kind => kind === 'error').length, 1, '主动结束的退出不得再报一次 process_exit')
})

test('stop 后轮次按时结束 → 不升级，进程继续可用', async () => {
  const h = await startSession({ prompt: '跑一个长任务', stopEscalationMs: 50 })
  await h.waitFor(event => event.kind === 'status' && event.state === 'running')

  await h.session.stop()
  await waitForRequest(h.process, 'interrupt')
  await h.push(abortedResultFrame())
  await h.waitFor(event => event.kind === 'status' && event.state === 'stopped')
  await tick(120)

  assert.equal(h.process.exited, false, '按时结束的轮次不得被升级结束进程')
  await h.session.continue('下一轮')
  assert.deepEqual(h.userTexts(), ['跑一个长任务', '下一轮'])
})
