/**
 * T103 [TEST] · 旅程 J3：关掉再打开，工作还在（spec US-003.1–.3；AC-007 / AC-008）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { createJourneyHarness, openTaskRoom } from './harness.ts'

const CODEX = { comboRef: 'codex/cli-login/gpt-5-codex/medium' }
const CLAUDE = { comboRef: 'claude-code/cli-login/claude-sonnet-4-5/high' }

test('J3.1 重启后 Task / Room / 消息 / Dispatch / ExecutionRef 全部读回', async () => {
  const h = await createJourneyHarness()
  const { task, room } = await openTaskRoom(h)
  await h.dispatch.send({ roomId: room.room_id, clientMessageId: 'm-1', body: '@codex 干活', mentions: [CODEX] })
  await h.elapseStartWindow()
  const before = { dispatches: h.projection.dispatchesOf(room.room_id), messages: h.projection.messagesOf(room.room_id) }
  const h2 = await h.restart()
  try {
    assert.equal(h2.tasks.listTasks()[0]?.task_id, task.task_id)
    assert.equal(h2.projection.messagesOf(room.room_id).length, before.messages.length)
    assert.equal(h2.projection.dispatchesOf(room.room_id).length, before.dispatches.length)
    assert.equal(h2.projection.executionsOf(before.dispatches[0]!.dispatch_id).length, 1)
  } finally { await h2.close() }
})

test('J3.2 在飞轮次重启后落 interrupted、Dispatch failed(interrupted)；对账不调 start / continue', async () => {
  const h = await createJourneyHarness()
  const { room } = await openTaskRoom(h)
  await h.dispatch.send({ roomId: room.room_id, clientMessageId: 'm-1', body: '@codex 干活', mentions: [CODEX] })
  await h.elapseStartWindow()
  const starts = h.executor.calls.start.length
  const h2 = await h.restart()
  try {
    const d = h2.projection.dispatchesOf(room.room_id)[0]
    assert.equal(h2.projection.executionsOf(d!.dispatch_id)[0]?.observed_state, 'interrupted')
    assert.deepEqual([d?.state, d?.failure_code], ['failed', 'interrupted'])
    assert.equal(h2.executor.calls.start.length, starts)
    assert.equal(h2.executor.calls.continue.length, 0)
  } finally { await h2.close() }
})

test('J3.2 会话不可达：ExecutionRef unknown、Dispatch 保持 submitted；放弃后 failed(unreachable)', async () => {
  const h = await createJourneyHarness()
  const { room } = await openTaskRoom(h)
  await h.dispatch.send({ roomId: room.room_id, clientMessageId: 'm-1', body: '@claude 干活', mentions: [CLAUDE] })
  await h.elapseStartWindow()
  const d = h.projection.dispatchesOf(room.room_id)[0]!
  const exec = h.projection.executionsOf(d.dispatch_id)[0]!
  h.executor.failTakeover(exec.executor_session_id)
  const h2 = await h.restart()
  try {
    assert.equal(h2.projection.executionsOf(d.dispatch_id)[0]?.observed_state, 'unknown')
    assert.equal(h2.projection.dispatchesOf(room.room_id)[0]?.state, 'submitted')
    assert.equal(h2.projection.taskList()[0]?.status, 'unknown')
    const abandoned = await h2.dispatch.abandon(exec.execution_id)
    assert.deepEqual([abandoned.state, abandoned.failure_code], ['failed', 'unreachable'])
  } finally { await h2.close() }
})

test('J3.1 多成员同时 pending（批量）：重启后每个成员各自按对账表落结论，互不串', async () => {
  const h = await createJourneyHarness()
  const { room } = await openTaskRoom(h)
  await h.dispatch.send({ roomId: room.room_id, clientMessageId: 'm-1', body: '@codex @claude 各看一遍', mentions: [CODEX, CLAUDE] })
  const h2 = await h.restart()
  try {
    const ds = h2.projection.dispatchesOf(room.room_id)
    assert.equal(ds.length, 2)
    for (const d of ds) assert.deepEqual([d.state, d.failure_code], ['failed', 'start_interrupted'])
    assert.equal(h2.executor.calls.start.length, 0)
  } finally { await h2.close() }
})
