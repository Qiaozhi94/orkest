/**
 * T102 [TEST] · 旅程 J2：让验证真正独立（spec US-002.1–.4；AC-004 / AC-005 / AC-006）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  CLAUDE, CODEX, createJourneyHarness, executionOf, openTaskRoom, reload, send, sendAndDeliver, sendDeliverAndAnswer,
} from './helpers.ts'
import type { JourneyHarness } from './helpers.ts'
import type { Room } from '@qiaozhi/orkest-core-domain'

async function implemented(h: JourneyHarness, room: Room, who = CODEX) {
  return sendDeliverAndAnswer(h, { roomId: room.room_id, clientMessageId: 'impl', body: '@codex 实现安装段', mentions: [who], mode: 'implement' }, '安装段写好了。')
}

test('J2.1 验证派工：新编号成员 + 新会话 + cold_start；同组合 → correlated', async () => {
  const h = await createJourneyHarness()
  try {
    const { room } = await openTaskRoom(h)
    const impl = await implemented(h, room)
    const verify = await sendAndDeliver(h, { roomId: room.room_id, clientMessageId: 'v-1', body: '@codex 验证', mentions: [CODEX], mode: 'verify', subjectDispatchId: impl.dispatch_id })

    assert.notEqual(verify.target_participant_id, impl.target_participant_id, '新参与者，不是默认成员')
    const participants = h.rooms.listParticipants(room.room_id)
    const implMember = participants.find(p => p.participant_id === impl.target_participant_id)
    const codexMembers = participants.filter(p => p.combo_ref === implMember?.combo_ref)
    assert.equal(codexMembers.length, 2, '同组合两个成员：默认成员 + 编号成员')
    const vExec = executionOf(h, verify.dispatch_id)
    assert.notEqual(vExec.executor_session_id, executionOf(h, impl.dispatch_id).executor_session_id, '新会话')
    assert.equal(vExec.cold_start, true)
    assert.equal(h.executor.calls.continue.length, 0, '验证不续派任何会话')
    assert.deepEqual(
      [verify.independence?.verdict, verify.independence?.newSession, verify.independence?.newParticipant, verify.independence?.sameCombo, verify.independence?.subjectDispatchId],
      ['correlated', true, true, true, impl.dispatch_id],
    )
  } finally { await h.close() }
})

test('J2.2 @ 一个正在执行且可引导的实现者并选验证：产生新派工而不是引导', async () => {
  const h = await createJourneyHarness()
  try {
    const { room } = await openTaskRoom(h)
    h.executor.setCapabilities('codex', { steer_followup: true })
    const impl = await sendAndDeliver(h, { roomId: room.room_id, clientMessageId: 'impl', body: '@codex 实现', mentions: [CODEX], mode: 'implement' })
    await h.executor.emit(executionOf(h, impl.dispatch_id).executor_session_id, { kind: 'text', delta: '正在写…', at: 1_790_000_000_000, elapsedMs: 0 })

    const r = await h.dispatch.send({ roomId: room.room_id, clientMessageId: 'v-1', body: '@codex 顺便验证', mentions: [CODEX], mode: 'verify' } as Parameters<JourneyHarness['dispatch']['send']>[0])
    assert.ok(r.ok)
    assert.equal(r.steers.length, 0, '不是引导')
    assert.equal(r.dispatches.length, 1, '是一条新派工')
    assert.notEqual(r.dispatches[0]?.target_participant_id, impl.target_participant_id, '目标在提交时已映射为编号成员')
    assert.equal(h.executor.calls.steer.length, 0)
  } finally { await h.close() }
})

test('J2.3 覆盖：扩大 → degraded 并记方向；只收窄 → 不降级', async () => {
  const h = await createJourneyHarness()
  try {
    const { task, room } = await openTaskRoom(h)
    const impl = await implemented(h, room)
    const expanded = await sendAndDeliver(h, {
      roomId: room.room_id, clientMessageId: 'v-1', body: '@claude 验证（给全部）', mentions: [CLAUDE], mode: 'verify', subjectDispatchId: impl.dispatch_id, override: { expanded: true },
    })
    assert.deepEqual([expanded.context_policy?.overridden, expanded.context_policy?.direction, expanded.independence?.verdict], [true, 'expanded', 'degraded'])

    // 验证的「任务目标」可由指令承担（spec FR-002），收窄去掉不算缺项；「结果」是必需项，不能去。
    const narrowed = await sendAndDeliver(h, {
      roomId: room.room_id, clientMessageId: 'v-2', body: '@claude 验证（不看目标）', mentions: [CLAUDE], mode: 'verify', subjectDispatchId: impl.dispatch_id,
      override: { removed: [{ kind: 'task', id: task.task_id }] },
    })
    assert.deepEqual([narrowed.context_policy?.overridden, narrowed.context_policy?.direction, narrowed.independence?.verdict], [true, 'narrowed', 'independent'])
  } finally { await h.close() }
})

test('J2.4 组合不同且未扩大覆盖 → independent', async () => {
  const h = await createJourneyHarness()
  try {
    const { room } = await openTaskRoom(h)
    const impl = await implemented(h, room)
    const verify = await sendAndDeliver(h, { roomId: room.room_id, clientMessageId: 'v-1', body: '@claude 验证', mentions: [CLAUDE], mode: 'verify', subjectDispatchId: impl.dispatch_id })
    assert.deepEqual([verify.independence?.verdict, verify.independence?.sameCombo, verify.context_policy?.overridden], ['independent', false, false])
  } finally { await h.close() }
})

test('J2.5 启动窗口内撤销验证派工：编号成员为 left；再发验证得到另一个编号成员', async () => {
  const h = await createJourneyHarness()
  try {
    const { room } = await openTaskRoom(h)
    const impl = await implemented(h, room)
    const first = await send(h, { roomId: room.room_id, clientMessageId: 'v-1', body: '@codex 验证', mentions: [CODEX], mode: 'verify', subjectDispatchId: impl.dispatch_id })
    await h.dispatch.cancelPendingStart(first.dispatch_id)
    const left = h.rooms.listParticipants(room.room_id).find(p => p.participant_id === first.target_participant_id)
    assert.equal(left?.state, 'left', '撤销后不留空成员')

    const second = await send(h, { roomId: room.room_id, clientMessageId: 'v-2', body: '@codex 再验证', mentions: [CODEX], mode: 'verify', subjectDispatchId: impl.dispatch_id })
    assert.notEqual(second.target_participant_id, first.target_participant_id, '每条消息一个编号成员')
    assert.equal(reload(h, second.dispatch_id).state, 'pending_start')
  } finally { await h.close() }
})
