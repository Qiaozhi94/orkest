/**
 * F008 NFR-001 / AC-011 —— 单轮无事件空闲超时：
 * 一轮在飞期间连续 `turnIdleMs` 收不到本会话的 `session/event` → 关 stdin → 宽限 → 经 runner 强杀进程组 → `process_exit` 结算，
 * 原因写「超时回收」、不出现「已停止」、不产生 `user_stopped` / `stopped`；遥测 / `state.updated` 通知不重置计时；
 * 待审批期间暂停、应答后恢复并重新计时；会话记录保留（不释放，#19）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { permissionParams } from './support/fake-zcode.ts'
import { harness, openReady } from './support/harness.ts'

const sleep = (ms: number) => new Promise(resolve => { setTimeout(resolve, ms) })

test('超时：关 stdin 进程自行退出 → process_exit「超时回收」，无「已停止」、无 stopped 状态', async () => {
  const h = harness({ timeouts: { turnIdleMs: 60 } })
  const { proc, seen } = await openReady(h, { prompt: '跑个长任务' })
  await seen.waitFor(() => proc.exited, 2000)
  await seen.waitFor(events => events.some(e => e.kind === 'status' && e.state === 'exited'))
  const error = seen.events.find(e => e.kind === 'error')
  assert.ok(error?.kind === 'error')
  assert.equal(error.code, 'process_exit')
  assert.match(error.message, /无任何事件，已回收进程；这是超时失败，不是停止/u)
  assert.doesNotMatch(error.message, /已停止/u)
  assert.equal(proc.stdinEnded, true, '先关 stdin')
  assert.equal(seen.events.some(e => e.kind === 'status' && e.state === 'stopped'), false)
  assert.equal(seen.events.some(e => e.kind === 'error' && e.code === 'user_stopped'), false)
})

test('超时：关 stdin 后宽限内不退出 → 经 runner 强杀进程组', async () => {
  const h = harness({ timeouts: { turnIdleMs: 50, terminateGraceMs: 50 } })
  h.runner.onSpawn = proc => { proc.exitsOnStdinEnd = false }
  const { proc, seen } = await openReady(h, { prompt: 'x' })
  await seen.waitFor(() => proc.exited, 2000)
  assert.equal(proc.stdinEnded, true)
  assert.equal(proc.terminated, 1, '宽限到期强杀（runner.terminate 回收整个 managed range，含 MCP 子进程）')
  await seen.waitFor(events => events.some(e => e.kind === 'error' && e.code === 'process_exit'))
})

test('计时只由本会话的 session/event 重置：持续有事件不超时；遥测 / state.updated 不算', async () => {
  const h = harness({ timeouts: { turnIdleMs: 80 } })
  const { proc, session, seen } = await openReady(h, { prompt: 'x' })
  for (let i = 0; i < 6; i += 1) { await sleep(40); proc.event('model.streaming', { kind: 'reasoning_delta', delta: '.' }) }
  assert.equal(proc.exited, false, '有事件就不超时')
  for (let i = 0; i < 6; i += 1) {
    await sleep(25)
    proc.push({ method: 'v4/telemetry/span', params: {} })
    proc.push({ method: 'process/mcpTelemetry', params: {} })
    proc.push({ method: 'state.updated', params: { patch: {} } })
  }
  await seen.waitFor(() => proc.exited, 2000)
  void session
})

test('待审批期间暂停计时；应答后恢复并重新计时', async () => {
  const h = harness({ timeouts: { turnIdleMs: 60 } })
  const { proc, session, seen } = await openReady(h, { prompt: '写文件' })
  void proc.reverse('interaction/requestPermission', permissionParams())
  await seen.waitFor(events => events.some(e => e.kind === 'approval_request'))
  await sleep(200)
  assert.equal(proc.exited, false, '用户想得久一点不算超时')
  await session.approve({ requestId: 'perm_4cc17d9e-fb29-4548-b2a9-99c3c9554930', decision: 'allow' })
  await seen.waitFor(() => proc.exited, 2000)
  const error = seen.events.find(e => e.kind === 'error')
  assert.ok(error?.kind === 'error' && error.code === 'process_exit')
})

test('轮次已结束（idle）不计时：空闲会话不会被回收', async () => {
  const h = harness({ timeouts: { turnIdleMs: 50 } })
  const { proc, session, seen } = await openReady(h, { prompt: 'x' })
  proc.event('turn.completed', {})
  await seen.waitFor(events => events.some(e => e.kind === 'status' && e.state === 'idle'))
  await sleep(150)
  assert.equal(proc.exited, false)
  await session.dispose()
})
