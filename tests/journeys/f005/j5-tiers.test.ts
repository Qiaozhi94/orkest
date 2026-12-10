/**
 * T105 [TEST] · 旅程 J5：能力档次（spec US-005；AC-009；FR-010）。协调调用顺带标记、用户覆盖、再次调用不改写用户值。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { CLAUDE_REF, CODEX_REF, coordinatorOf, createJourneyHarness, llmOf, openTaskRoom } from './helpers.ts'

test('J5.1 协调调用顺带标档次（auto）；用户覆盖（user）；再次调用不改写 user；没有单独的标档调用', async () => {
  let h = await createJourneyHarness()
  try {
    const { room } = await openTaskRoom(h)
    llmOf(h).script({ action: 'done', reason: '无', tiers: [{ combo_ref: CODEX_REF, tier: 'strong', basis: '复杂任务表现好' }, { combo_ref: CLAUDE_REF, tier: 'standard', basis: '一般' }] })
    await coordinatorOf(h).askCoordinator(room.room_id, { reason: 'user_asked', idempotencyKey: 'a1' })
    assert.deepEqual(coordinatorOf(h).tiers().map(t => [t.combo_ref, t.tier, t.source]).sort(), [[CLAUDE_REF, 'standard', 'auto'], [CODEX_REF, 'strong', 'auto']].sort())
    await coordinatorOf(h).overrideTier(CODEX_REF, 'economy')
    llmOf(h).script({ action: 'done', reason: '无', tiers: [{ combo_ref: CODEX_REF, tier: 'strong', basis: '再标一次' }] })
    await coordinatorOf(h).askCoordinator(room.room_id, { reason: 'user_asked', idempotencyKey: 'a2' })
    assert.deepEqual(coordinatorOf(h).tiers().find(t => t.combo_ref === CODEX_REF), { ...coordinatorOf(h).tiers().find(t => t.combo_ref === CODEX_REF), tier: 'economy', source: 'user' })
    assert.equal(llmOf(h).calls.length, 2, '档次只在协调调用里顺带完成')
    h = await h.restart()
    assert.equal(coordinatorOf(h).tiers().find(t => t.combo_ref === CODEX_REF)?.tier, 'economy', '重启后仍在')
  } finally { await h.close() }
})
