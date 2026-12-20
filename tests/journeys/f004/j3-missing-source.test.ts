/**
 * T103 [TEST] · 旅程 J3：缺项显式失败（spec §3 边界场景；FR-002 必需项；TR-001；AC-003）。
 *
 * 失败码的口径（Round 4 DOC-027 / 030、Round 5 DOC-032 / 033）：必需来源没有候选 → `missing_source`；有候选但回答不可读
 * → `unreadable_source`；两者都不得被交付兜底改写成 `start_interrupted`，失败的验证派工不留下空的编号成员。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  at, CLAUDE, CODEX, createJourneyHarness, executionOf, handedOff, openTaskRoom, reload, sendAndDeliver, sendDeliverAndAnswer,
} from './helpers.ts'
import type { F004Dispatch, JourneyHarness } from './helpers.ts'
import { answerAndSettle, CODEX_REF, handoff } from '../f005/helpers.ts'

function assertFailedVisibly(h: JourneyHarness, roomId: string, d: F004Dispatch, code: 'missing_source' | 'unreadable_source'): void {
  assert.equal(d.state, 'failed')
  assert.equal(d.failure_code, code, `失败码原样落盘，不是 ${d.failure_code}`)
  assert.equal(handedOff(h, d.dispatch_id), false, '不交给执行器')
  assert.ok(h.projection.roomTimeline(roomId).some(r => r.sourceKey === `dispatch:${d.dispatch_id}:failed`), 'typed failure 出现在 Room 时间线')
}

test('J3.1 检视对象不在候选里（F033：返工不再新派）→ missing_source，假执行器零调用', async () => {
  const h = await createJourneyHarness()
  try {
    const { room } = await openTaskRoom(h)
    await sendDeliverAndAnswer(h, { roomId: room.room_id, clientMessageId: 'impl', body: '@codex 实现', mentions: [CODEX], mode: 'implement' }, '写好了。')
    const calls = h.executor.calls.start.length + h.executor.calls.continue.length
    const rework = await sendAndDeliver(h, { roomId: room.room_id, clientMessageId: 'rw', body: '@claude 检视', mentions: [CLAUDE], mode: 'verify', subjectDispatchId: 'dsp_nope' })
    assertFailedVisibly(h, room.room_id, rework, 'missing_source')
    assert.equal(h.executor.calls.start.length + h.executor.calls.continue.length, calls)
  } finally { await h.close() }
})

test('J3.2 没有可验证结果的验证 → missing_source，F062 专职检视成员保持 active', async () => {
  const h = await createJourneyHarness()
  try {
    const { room } = await openTaskRoom(h)
    const verify = await sendAndDeliver(h, { roomId: room.room_id, clientMessageId: 'v', body: '@claude 验证', mentions: [CLAUDE], mode: 'verify' })
    assertFailedVisibly(h, room.room_id, verify, 'missing_source')
    const member = h.rooms.listParticipants(room.room_id).find(p => p.participant_id === verify.target_participant_id)
    assert.equal(member?.state, 'active', 'F062 专职检视成员不因 missing_source 置 left')
  } finally { await h.close() }
})

test('J3.3 主动停止的实现不作被验证对象', async () => {
  const h = await createJourneyHarness()
  try {
    const { room } = await openTaskRoom(h)
    h.executor.setCapabilities('codex', { stop: true })
    const impl = await sendAndDeliver(h, { roomId: room.room_id, clientMessageId: 'impl', body: '@codex 实现', mentions: [CODEX], mode: 'implement' })
    await h.dispatch.stop(impl.dispatch_id)
    await h.executor.emit(executionOf(h, impl.dispatch_id).executor_session_id, { kind: 'status', state: 'stopped', ...at })
    assert.equal(reload(h, impl.dispatch_id).state, 'settled')
    const verify = await sendAndDeliver(h, { roomId: room.room_id, clientMessageId: 'v', body: '@claude 验证', mentions: [CLAUDE], mode: 'verify' })
    assertFailedVisibly(h, room.room_id, verify, 'missing_source')
  } finally { await h.close() }
})

test('J3.4 回到实现（F033：视同返工）时上次结果不可读（会话丢失、换新会话后要渲染）→ unreadable_source', async () => {
  const h = await createJourneyHarness()
  try {
    const { room } = await openTaskRoom(h)
    const impl = await sendDeliverAndAnswer(h, { roomId: room.room_id, clientMessageId: 'impl', body: '@codex 实现', mentions: [CODEX], mode: 'implement' }, '写好了。')
    const v = await sendAndDeliver(h, { roomId: room.room_id, clientMessageId: 'v', body: '@claude 验证', mentions: [CLAUDE], mode: 'verify', subjectDispatchId: impl.dispatch_id })
    assert.equal((await handoff(h, v.dispatch_id, { action: 'next_member', combo_ref: CODEX_REF, mode: 'implement', instruction: '补 corepack enable', reason: '不通过' })).ok, true)
    await answerAndSettle(h, v.dispatch_id, '第二步少了 corepack enable。')
    const session = executionOf(h, impl.dispatch_id).executor_session_id
    h.executor.setAlive(session, false)
    h.executor.failTakeover(session)
    h.executor.failLogRead(session)
    const rework = await sendAndDeliver(h, { roomId: room.room_id, clientMessageId: 'rw', body: '@codex 按意见改', mentions: [CODEX], mode: 'implement' })
    assertFailedVisibly(h, room.room_id, rework, 'unreadable_source')
  } finally { await h.close() }
})

test('J3.5 讨论模式遇到不可读回答 → unreadable_source；收窄去掉该回答后成功', async () => {
  const h = await createJourneyHarness()
  try {
    const { room } = await openTaskRoom(h)
    const impl = await sendDeliverAndAnswer(h, { roomId: room.room_id, clientMessageId: 'impl', body: '@codex 实现', mentions: [CODEX], mode: 'implement' }, '写好了。')
    h.executor.failLogRead(executionOf(h, impl.dispatch_id).executor_session_id)
    const failed = await sendAndDeliver(h, { roomId: room.room_id, clientMessageId: 'd-1', body: '@claude 大家怎么看', mentions: [CLAUDE], mode: 'discuss' })
    assertFailedVisibly(h, room.room_id, failed, 'unreadable_source')

    const narrowed = await sendAndDeliver(h, {
      roomId: room.room_id, clientMessageId: 'd-2', body: '@claude 不看 codex 的回答再聊', mentions: [CLAUDE], mode: 'discuss',
      override: { removed: [{ kind: 'answer', id: impl.dispatch_id }] },
    })
    assert.equal(narrowed.state, 'submitted')
    assert.equal(narrowed.context_policy?.direction, 'narrowed')
  } finally { await h.close() }
})
