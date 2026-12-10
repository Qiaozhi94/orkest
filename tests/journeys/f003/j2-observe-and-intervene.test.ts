/**
 * T102 [TEST] · 旅程 J2：观察执行过程并在运行中干预
 * （spec US-002.1–.5；AC-004 / AC-005 / AC-006 / AC-014 / AC-016）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { createJourneyHarness, openTaskRoom } from './harness.ts'
import type { JourneyHarness } from './harness.ts'

const CODEX = { comboRef: 'codex/cli-login/gpt-5-codex/medium' }
const ZCODE = { comboRef: 'zcode/cli-login/glm-4.6/default' }
const at = { at: 1_790_000_000_000, elapsedMs: 0 }

/** 派一次工并让它进入 running，返回会话与 Dispatch。 */
async function running(h: JourneyHarness, mention = CODEX) {
  const { room } = await openTaskRoom(h)
  const sent = await h.dispatch.send({ roomId: room.room_id, clientMessageId: 'm-1', body: '@成员 干活', mentions: [mention] })
  assert.ok(sent.ok)
  await h.elapseStartWindow()
  const dispatch = h.projection.dispatchesOf(room.room_id)[0]
  assert.ok(dispatch)
  const exec = h.projection.executionsOf(dispatch.dispatch_id)[0]
  assert.ok(exec)
  await h.executor.emit(exec.executor_session_id, { kind: 'text', delta: '正在看 README…', ...at })
  return { room, dispatch, exec }
}

test('J2.4 点发送后时间线立即出现 pending_start 行（先于交给执行器）', async () => {
  const h = await createJourneyHarness()
  try {
    const { room } = await openTaskRoom(h)
    const sent = await h.dispatch.send({ roomId: room.room_id, clientMessageId: 'm-1', body: '@codex 干活', mentions: [CODEX] })
    assert.ok(sent.ok)
    assert.equal(sent.dispatches[0]?.state, 'pending_start')
    assert.ok(h.projection.roomTimeline(room.room_id).some(r => r.sourceKey === `dispatch:${sent.dispatches[0]?.dispatch_id}:pending_start`))
    await h.dispatch.cancelPendingStart(sent.dispatches[0]!.dispatch_id)
    await h.elapseStartWindow()
    assert.equal(h.executor.calls.start.length, 0, '窗口内撤销不产生执行器会话')
    assert.equal(h.projection.executionsOf(sent.dispatches[0]!.dispatch_id).length, 0)
  } finally { await h.close() }
})

test('J2.1 事件流驱动 ExecutionRef：首个可见事件后为 running 且记录首响时间', async () => {
  const h = await createJourneyHarness()
  try {
    const { dispatch } = await running(h)
    const exec = h.projection.executionsOf(dispatch.dispatch_id)[0]
    assert.equal(exec?.observed_state, 'running')
    assert.ok(exec?.first_visible_event_at)
  } finally { await h.close() }
})

test('J2.2 steer_followup = true：追加一句以引导投递进当前轮并写 RoomMessage，不建新 Dispatch', async () => {
  const h = await createJourneyHarness()
  try {
    h.executor.setCapabilities('codex', { steer_followup: true })
    const { room, exec } = await running(h)
    const sent = await h.dispatch.send({ roomId: room.room_id, clientMessageId: 'm-2', body: '@codex 顺便加上卸载段', mentions: [CODEX] })
    assert.ok(sent.ok)
    assert.equal(sent.dispatches.length, 0)
    assert.equal(sent.steers.length, 1)
    assert.deepEqual(h.executor.calls.steer.map(s => s.sessionId), [exec.executor_session_id])
    assert.equal(h.projection.dispatchesOf(room.room_id).length, 1)
  } finally { await h.close() }
})

test('J2.2 steer_followup = false（zcode）：整条拒绝、原因为「不支持引导追加」、什么都不写', async () => {
  const h = await createJourneyHarness()
  try {
    h.executor.setCapabilities('zcode', { steer_followup: false, stop: false })
    const { room } = await running(h, ZCODE)
    const sent = await h.dispatch.send({ roomId: room.room_id, clientMessageId: 'm-2', body: '@zcode 再补一句', mentions: [ZCODE] })
    assert.equal(sent.ok, false)
    if (!sent.ok) {
      assert.match(sent.message, /不支持引导追加/)
      assert.doesNotMatch(sent.message, /后续版本/)
    }
    assert.equal(h.projection.messagesOf(room.room_id).length, 1)
  } finally { await h.close() }
})

test('J2.3 stop = true：停止后 ExecutionRef stopped、Dispatch settled', async () => {
  const h = await createJourneyHarness()
  try {
    h.executor.setCapabilities('codex', { stop: true })
    const { dispatch, exec } = await running(h)
    await h.dispatch.stop(dispatch.dispatch_id)
    await h.executor.emit(exec.executor_session_id, { kind: 'status', state: 'stopped', ...at })
    assert.equal(h.projection.executionsOf(dispatch.dispatch_id)[0]?.observed_state, 'stopped')
    assert.equal(h.projection.dispatchesOf(dispatch.room_id)[0]?.state, 'settled')
  } finally { await h.close() }
})

test('J2.5 审批：Room 内允许后回到 running；重复应答只回送一次', async () => {
  const h = await createJourneyHarness()
  try {
    h.executor.setCapabilities('codex', { approvals: true, approvals_active: true })
    const { dispatch, exec } = await running(h)
    await h.executor.emit(exec.executor_session_id, {
      kind: 'approval_request', requestId: '1', approvalKind: 'command_execution', detail: { command: 'rm -rf build' }, ...at,
    })
    assert.equal(h.projection.executionsOf(dispatch.dispatch_id)[0]?.observed_state, 'waiting_approval')
    // F018：单次应答显式给出目标执行。
    await h.dispatch.answerApproval({ executionId: exec.execution_id, requestId: '1', decision: 'allow' })
    await h.dispatch.answerApproval({ executionId: exec.execution_id, requestId: '1', decision: 'allow' })
    assert.equal(h.executor.calls.approve.length, 1)
    assert.equal(h.executor.calls.approve[0]?.sessionId, exec.executor_session_id)
    await h.executor.emit(exec.executor_session_id, { kind: 'status', state: 'running', ...at })
    assert.equal(h.projection.executionsOf(dispatch.dispatch_id)[0]?.observed_state, 'running')
  } finally { await h.close() }
})
