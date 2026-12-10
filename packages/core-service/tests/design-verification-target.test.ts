/**
 * F016-CODE-009 回归（design §4「推荐的缺省目标」「能力推荐」）：`startCombo: verify` 的首派（设计节点，行为「实现」、测试轨）。
 *
 * 不带 comboRef 时缺省组合是任务内最近一次实现的组合；设计节点非冷启动，按组合映射到缺省成员就是开发实现者、续用其会话 →
 * 交付 `track_violation`。首派一律落所选组合的新编号成员（新会话）——带不带 comboRef 都一样；确认时照常建这个成员。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { defaultMemberIdOf, executionIdOf, numberedMemberIdOf } from '@qiaozhi/orkest-core-domain'

import { CoordinatorService } from '../src/logic.ts'
import { CLAUDE, CODEX, DEFAULT_FACTS, dispatchHarness } from './support/dispatch-harness.ts'

async function implemented(implementer = CLAUDE) {
  const h = await dispatchHarness({ f005: { facts: () => DEFAULT_FACTS } })
  const impl = await h.dispatched('m-1', `@${implementer === CLAUDE ? 'claude' : 'codex'} 实现`, [implementer.comboRef])
  h.executors.writeTurn(impl.sessionId, impl.executionId, 'completed', '实现的回答')
  await h.emit(impl.sessionId, { kind: 'turn_completed', at: 0, elapsedMs: 0 })
  await h.dispatch.idle()
  return { h, impl: h.f.store.get('dispatches', impl.dispatchId)!, implSession: impl.sessionId }
}

for (const withCombo of [false, true]) {
  test(`为主张设计验证（${withCombo ? '带' : '不带'} comboRef）：目标是新编号成员，确认后交付、不 track_violation`, async () => {
    const { h, impl, implSession } = await implemented()
    try {
      const rec = await h.dispatch.capability.proposeForCapability({
        capabilityId: 'evidence', requestId: 'design', roomId: h.room.room_id, behavior: 'implement', instruction: '为主张设计验证', startCombo: { comboId: 'verify' },
        ...(withCombo ? { comboRef: CLAUDE.comboRef } : {}),
      })
      assert.ok(!('ok' in rec), JSON.stringify(rec))
      assert.equal(rec.combo_snapshot.combo_ref, CLAUDE.comboRef)
      assert.equal(rec.target_defaulted, withCombo ? undefined : true)
      assert.notEqual(rec.target_participant_id, impl.target_participant_id, '不是开发实现者')
      const confirmed = await h.dispatch.startProposed(rec.dispatch_id, { idempotencyKey: 'c-1' })
      assert.ok(!('ok' in confirmed), JSON.stringify(confirmed))
      await h.elapse()
      const d = h.f.store.get('dispatches', rec.dispatch_id)!
      assert.deepEqual([d.state, d.failure_code, d.track], ['submitted', undefined, 'test'])
      assert.equal(h.f.store.get('participants', d.target_participant_id)?.state, 'active', '确认时建了编号成员')
      assert.notEqual(h.f.store.get('executions', executionIdOf(d.dispatch_id))?.executor_session_id, implSession, '新会话')
    } finally { await h.f.close() }
  })
}

test('为主张设计验证：草稿改了组合 → 仍落新组合的新编号成员（不退回缺省成员），确认时建它', async () => {
  const { h } = await implemented()
  try {
    const rec = await h.dispatch.capability.proposeForCapability({ capabilityId: 'evidence', requestId: 'design', roomId: h.room.room_id, behavior: 'implement', instruction: '为主张设计验证', startCombo: { comboId: 'verify' } })
    assert.ok(!('ok' in rec), JSON.stringify(rec))
    const confirmed = await h.dispatch.startProposed(rec.dispatch_id, { idempotencyKey: 'c-1', overrides: { comboRef: CODEX.comboRef } })
    assert.ok(!('ok' in confirmed), JSON.stringify(confirmed))
    assert.equal(confirmed.target_participant_id, numberedMemberIdOf(h.room.room_id, CODEX.comboRef, rec.dispatch_id))
    assert.notEqual(confirmed.target_participant_id, defaultMemberIdOf(h.room.room_id, CODEX.comboRef))
    assert.equal(h.f.store.get('participants', confirmed.target_participant_id)?.state, 'active')
  } finally { await h.f.close() }
})

test('F016-CODE-055 为主张设计验证：输入框只换组合（@ 开发实现者的组合）发送 → 落新组合的新编号成员，不落实现者、不 track_violation', async () => {
  const { h, impl, implSession } = await implemented(CODEX)
  try {
    const coordinator = new CoordinatorService({ ...h.f, comboFacts: async () => DEFAULT_FACTS }, h.dispatch)
    h.dispatch.setRecommendationConfirmer(input => coordinator.confirmBySend(input))
    const rec = await h.dispatch.capability.proposeForCapability({ capabilityId: 'evidence', requestId: 'design', roomId: h.room.room_id, behavior: 'implement', instruction: '为主张设计验证', startCombo: { comboId: 'verify' }, comboRef: CLAUDE.comboRef })
    assert.ok(!('ok' in rec), JSON.stringify(rec))
    assert.equal(impl.target_participant_id, defaultMemberIdOf(h.room.room_id, CODEX.comboRef), '前提：开发实现者是 Codex 缺省成员')
    // 输入框里把 @ 改成 Codex（按组合 @），其余不动。
    const sent = await h.dispatch.send({ roomId: h.room.room_id, clientMessageId: 'm-draft', body: rec.instruction, mentions: [{ comboRef: CODEX.comboRef }], recommendationId: rec.dispatch_id })
    assert.ok(sent.ok, sent.ok ? '' : `${sent.code}: ${sent.message}`)
    await h.elapse()
    const d = h.f.store.get('dispatches', rec.dispatch_id)!
    assert.equal(d.target_participant_id, numberedMemberIdOf(h.room.room_id, CODEX.comboRef, rec.dispatch_id), '新组合的新编号成员')
    assert.notEqual(d.target_participant_id, impl.target_participant_id, '不是开发实现者')
    assert.deepEqual([d.state, d.failure_code, d.track], ['submitted', undefined, 'test'])
    assert.notEqual(h.f.store.get('executions', executionIdOf(d.dispatch_id))?.executor_session_id, implSession, '新会话')
  } finally { await h.f.close() }
})
