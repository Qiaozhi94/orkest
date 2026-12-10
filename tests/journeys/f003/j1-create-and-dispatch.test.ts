/**
 * T101 [TEST] · 旅程 J1：建任务 → @ 派工（spec US-001.1–.4；AC-001 / AC-002 / AC-003）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { createJourneyHarness, openTaskRoom } from './harness.ts'

const CODEX = { comboRef: 'codex/cli-login/gpt-5-codex/medium' }

test('J1.1 建任务同时建主 Room；Room 只有用户参与者，不启动任何执行', async () => {
  const h = await createJourneyHarness()
  try {
    const { task, room } = await openTaskRoom(h)
    assert.equal(room.task_id, task.task_id)
    const participants = h.rooms.listParticipants(room.room_id)
    assert.deepEqual(participants.map(p => p.kind), ['user'])
    assert.equal(h.executor.calls.start.length, 0)
    // 同一幂等键重复创建只得到同一对
    const again = await openTaskRoom(h)
    assert.equal(again.task.task_id, task.task_id)
    assert.equal(again.room.room_id, room.room_id)
    assert.equal(h.tasks.listTasks().length, 1)
  } finally { await h.close() }
})

test('J1.2 @ 一个成员：写 RoomMessage，建 origin = user、adoption = pending 的 Dispatch，窗口到期后首派建会话', async () => {
  const h = await createJourneyHarness()
  try {
    const { room } = await openTaskRoom(h)
    const sent = await h.dispatch.send({ roomId: room.room_id, clientMessageId: 'm-1', body: '@codex 把 README 的安装段补全', mentions: [CODEX] })
    assert.ok(sent.ok)
    assert.equal(sent.dispatches.length, 1)
    const [d] = sent.dispatches
    assert.equal(d?.origin, 'user')
    assert.equal(d?.adoption, 'pending')
    assert.equal(d?.source_message_id, sent.message.message_id)
    assert.deepEqual(sent.message.mentions, [d?.target_participant_id])
    assert.equal(h.executor.calls.start.length, 0, '启动窗口内不交给执行器')
    await h.elapseStartWindow()
    assert.equal(h.executor.calls.start.length, 1)
    assert.equal(h.projection.dispatchesOf(room.room_id)[0]?.state, 'submitted')
  } finally { await h.close() }
})

test('J1.3 同一客户端消息 id 重试：只有一条消息、一个成员、一个 Dispatch，返回同一结果', async () => {
  const h = await createJourneyHarness()
  try {
    const { room } = await openTaskRoom(h)
    const input = { roomId: room.room_id, clientMessageId: 'm-1', body: '@codex 补全安装段', mentions: [CODEX] }
    const first = await h.dispatch.send(input)
    const second = await h.dispatch.send(input)
    assert.deepEqual(second, first, '重试返回同一结果，而不是被自己的 pending_start 判为在飞')
    assert.equal(h.projection.messagesOf(room.room_id).length, 1)
    assert.equal(h.projection.dispatchesOf(room.room_id).length, 1)
    assert.equal(h.rooms.listParticipants(room.room_id).filter(p => p.kind === 'agent').length, 1)
  } finally { await h.close() }
})

test('J1.4 没有 @：服务端拒绝并说明，自动路由在暂未开放；什么都不写', async () => {
  const h = await createJourneyHarness()
  try {
    const { room } = await openTaskRoom(h)
    const sent = await h.dispatch.send({ roomId: room.room_id, clientMessageId: 'm-1', body: '把 README 补全', mentions: [] })
    assert.equal(sent.ok, false)
    if (!sent.ok) assert.match(sent.message, /@/)
    assert.equal(h.projection.messagesOf(room.room_id).length, 0)
    assert.equal(h.projection.dispatchesOf(room.room_id).length, 0)
  } finally { await h.close() }
})
