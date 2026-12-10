/**
 * stop 的超时升级：CLI 应答了 `turn/interrupt` 却迟迟不给 `turn/completed` 时，执行不得永久 running——
 * Core 的陈旧扫描遇会话存活即跳过，只能由适配器经终止路径结束进程。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { createCodexAdapter } from '../src/index.ts'
import { EventCollector, FakeRunner, sleep } from './support.ts'

async function openRunning(stopEscalationMs: number): Promise<{
  runner: FakeRunner
  session: Awaited<ReturnType<ReturnType<typeof createCodexAdapter>['open']>>
  collector: EventCollector
  threadId: string
  turnId: string
}> {
  const runner = new FakeRunner()
  const adapter = createCodexAdapter({ runner, stopEscalationMs })
  const session = await adapter.open({ executionId: 'exec-stop-escalation', workspace: '/tmp/ws', prompt: '第一轮' })
  const collector = new EventCollector(session)
  const threadId = session.sessionRef.sessionId
  const turnId = runner.last.activeTurnId as string
  runner.last.notify('turn/started', { threadId, turn: { id: turnId, status: 'inProgress', items: [] } })
  await collector.waitForState('running')
  return { runner, session, collector, threadId, turnId }
}

test('stop 后 CLI 不给终态 → 超时结束进程，顺序为 stopped → error → exited', async () => {
  const { runner, session, collector } = await openRunning(50)

  await session.stop()
  // 假 server 应答了 interrupt，但不发 turn/completed。

  await collector.waitForState('exited')
  assert.equal(runner.last.terminated, true, '超时之后必须经终止路径结束进程，否则执行永久 running')
  const kinds = collector.events.map(event => (event.kind === 'status' ? `status:${event.state}` : event.kind))
  const stoppedAt = kinds.indexOf('status:stopped')
  const errorAt = kinds.indexOf('error')
  assert.ok(stoppedAt >= 0 && stoppedAt < errorAt && errorAt < kinds.indexOf('status:exited'), `实收：${kinds.join(',')}`)
  const failure = collector.events[errorAt]
  assert.ok(failure?.kind === 'error')
  assert.equal(failure.code, 'process_exit')
  assert.match(failure.message, /interrupt/u)
  assert.equal(kinds.filter(kind => kind === 'error').length, 1, '主动结束的退出不得再报一次 process_exit')
})

test('stop 后轮次按时结束 → 不升级，会话继续可用', async () => {
  const { runner, session, collector, threadId, turnId } = await openRunning(50)

  await session.stop()
  runner.last.notify('turn/completed', { threadId, turn: { id: turnId, status: 'interrupted', items: [] } })
  await collector.waitForState('stopped')
  await sleep(120)

  assert.equal(runner.last.terminated, false, '按时结束的轮次不得被升级结束进程')
  assert.equal(collector.states().includes('exited'), false)
  await session.dispose()
})
