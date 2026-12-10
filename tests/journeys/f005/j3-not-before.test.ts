/**
 * T103 [TEST] · 旅程 J3：额度排期（spec US-003；AC-008；ADR-0011 修订第 1 条的状态转移表）。
 *
 * 可控时钟 + fixture 额度：排期中无待确认提醒；到点恢复 → schedule_due 且可确认（DOC-065）；到点仍不足 → 顺延到新的真实重置
 * 时间、schedule_postponed，顺延后再次到点仍提醒；未到点确认被服务端拒绝（not_yet_due）；重启前后派生结果一致。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { advanceScheduleTo, answerAndSettle, attentionOf, CODEX, CODEX_REF, coordinatorOf, createJourneyHarness, handoff, isRejected, onlyRecommendation, openTaskRoom, reload, sendAndDeliver } from './helpers.ts'

/** 测试台时钟从 2026-09-23T10:00Z 起走（core fixture）；重置时间必须在它之后，否则一落库就已过点。 */
const T0 = Date.UTC(2026, 8, 23, 10, 0, 0)
const RESET_1 = T0 + 3_600_000
const RESET_2 = T0 + 7_200_000
const exhausted = (resetsAt: number) => [{ label: '5h', usedPercent: 100, resetsAt }]

async function scheduled(h: Awaited<ReturnType<typeof createJourneyHarness>>) {
  h.executor.setCapabilities('codex', { rate_limits: true } as never)
  h.executor.setRateLimits('codex', exhausted(RESET_1))
  const { room } = await openTaskRoom(h)
  // F033：讨论之后排期再实现在出边上（规划已并入实现，实现节点只允许交给检视）。
  const d = await sendAndDeliver(h, { roomId: room.room_id, clientMessageId: 'm', body: '@codex 讨论方案', mentions: [CODEX], mode: 'discuss' })
  await handoff(h, d.dispatch_id, { action: 'pause_until_quota', instruction: '给下一位成员的信息', combo_ref: CODEX_REF, mode: 'implement', reason: '额度用完了' })
  await answerAndSettle(h, d.dispatch_id, '计划好了。')
  return { room, rec: onlyRecommendation(h, d.dispatch_id) }
}

test('J3.1 排期：not_before = 真实重置时间，排期中没有待确认提醒；未到点确认被拒（not_yet_due）', async () => {
  const h = await createJourneyHarness()
  try {
    const { room, rec } = await scheduled(h)
    assert.equal(Date.parse(rec.not_before ?? ''), RESET_1)
    assert.equal(attentionOf(h, room.room_id).some(a => a.ref.id === rec.dispatch_id), false)
    const early = await coordinatorOf(h).confirm(rec.dispatch_id, { idempotencyKey: 'early' })
    assert.ok(isRejected(early) && early.rule === 'not_yet_due')
  } finally { await h.close() }
})

test('J3.2 到点恢复 → schedule_due，可确认（不按 pause_until_quota 规则校验）', async () => {
  const h = await createJourneyHarness()
  try {
    const { room, rec } = await scheduled(h)
    h.executor.setRateLimits('codex', [{ label: '5h', usedPercent: 10, resetsAt: RESET_2 }])
    await advanceScheduleTo(h, RESET_1)
    assert.ok(attentionOf(h, room.room_id).some(a => a.code === 'schedule_due' && a.ref.id === rec.dispatch_id))
    const ok = await coordinatorOf(h).confirm(rec.dispatch_id, { idempotencyKey: 'due' })
    assert.ok(!isRejected(ok))
    assert.equal(reload(h, rec.dispatch_id).state, 'pending_start')
  } finally { await h.close() }
})

test('J3.3 到点仍不足 → 顺延到新的真实重置时间（schedule_postponed）；顺延后再次到点仍提醒；重启后派生一致', async () => {
  let h = await createJourneyHarness()
  try {
    const { room, rec } = await scheduled(h)
    h.executor.setRateLimits('codex', exhausted(RESET_2))
    await advanceScheduleTo(h, RESET_1)
    assert.equal(Date.parse((reload(h, rec.dispatch_id) as { not_before?: string }).not_before ?? ''), RESET_2)
    assert.ok(attentionOf(h, room.room_id).some(a => a.code === 'schedule_postponed'))
    const before = attentionOf(h, room.room_id)
    h = await h.restart()
    assert.deepEqual(attentionOf(h, room.room_id), before, '只用持久字段派生：重启前后一致、不补发')
    h.executor.setRateLimits('codex', [{ label: '5h', usedPercent: 0, resetsAt: RESET_2 + 1 }])
    await advanceScheduleTo(h, RESET_2)
    assert.ok(attentionOf(h, room.room_id).some(a => a.code === 'schedule_due' && a.sourceKey.endsWith(String(new Date(RESET_2).toISOString()))))
  } finally { await h.close() }
})
