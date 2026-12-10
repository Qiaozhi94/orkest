/**
 * T106 [TEST] · 旅程 J6：先手推荐率（spec FR-011；AC-010；TR-003）。
 *
 * 分母 = recommendation_outcome 非空的推荐（含过期）；分子 = 原样确认、且落在「下一条消息」之前、且不是用户发起的协调产生的。
 * 期望值逐条手算写在用例里，与只读计算的结果比对。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { answerAndSettle, CLAUDE_REF, CODEX, coordinatorOf, createJourneyHarness, handoff, onlyRecommendation, openTaskRoom, send, sendAndDeliver } from './helpers.ts'
import type { JourneyHarness } from './helpers.ts'

/** 只读计算（design §6 `firstMoverRate`，T014）；在测试台上以当前存储快照调用。 */
async function firstMoverRateOf(h: JourneyHarness): Promise<{ numerator: number; denominator: number; rate?: number }> {
  const domain = await import('@qiaozhi/orkest-core-domain') as { firstMoverRate?: (snapshot: unknown) => { numerator: number; denominator: number; rate?: number } }
  if (domain.firstMoverRate === undefined) throw new Error('未实现：core-domain 没有 firstMoverRate（承接 T014）')
  return domain.firstMoverRate(h.raw.store.snapshot())
}

test('J6.1 原样确认计入分子；过期计入分母；用户在推荐落库前已发消息的不进分子', async () => {
  const h = await createJourneyHarness()
  try {
    const { room } = await openTaskRoom(h)
    const make = async (id: string) => {
      const d = await sendAndDeliver(h, { roomId: room.room_id, clientMessageId: id, body: `@codex 实现 ${id}`, mentions: [CODEX], mode: 'implement' })
      await handoff(h, d.dispatch_id, { action: 'next_member', instruction: '给下一位成员的信息', combo_ref: CLAUDE_REF, mode: 'verify', reason: 'r' })
      await answerAndSettle(h, d.dispatch_id, `完成 ${id}`)
      return onlyRecommendation(h, d.dispatch_id)
    }
    const accepted = await make('m-1')
    await coordinatorOf(h).confirm(accepted.dispatch_id, { idempotencyKey: 'c1' })
    await h.elapseStartWindow()
    const expired = await make('m-2')
    await send(h, { roomId: room.room_id, clientMessageId: 'm-3', body: '@codex 另起一件事', mentions: [CODEX], mode: 'discuss' })
    await h.elapseStartWindow()
    void expired
    // 手算：分母 = 已确认 1 + 过期 1 = 2；分子 = 原样确认且早于下一条消息的 1。
    assert.deepEqual(await firstMoverRateOf(h), { numerator: 1, denominator: 2, rate: 0.5 })
  } finally { await h.close() }
})
