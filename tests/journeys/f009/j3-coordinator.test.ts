/**
 * T103 [TEST] · 旅程 J3：协调入口（spec US-004；AC-005；FR-005 / IR-006）。
 *
 * 提醒行模型（`attention-rows.ts`）给出的「请协调者分析」动作带对的 `reason` 与 `about`，经动作执行器对接真实服务：
 * `member_done_no_suggestion` → `no_suggestion`；`coordinator_failed` → 沿用失败那次调用的 `trigger`；
 * 协调形态卡头的载体切换与清除。（`schedule_due(unreadable)` → `quota_replan` 在 J4。）
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  actionModel, answerAndSettle, attentionItemsOf, attentionRows, CLAUDE_REF, CODEX, coordinatorApiOf, createJourneyHarness, isRejected, llmOf,
  openTaskRoom, rowContextOf, sendAndDeliver,
} from './helpers.ts'

const TODO = {}
let seq = 0
const newKey = () => `j3-${++seq}`

type Action = { kind: string; reason?: string; about?: string; roomId?: string }
const askOf = (row: { actions: readonly { action: Action }[] }) => row.actions.map(a => a.action).find(a => a.kind === 'ask')

test('J3.1 成员完成但没给建议 → 提醒行的协调入口带 no_suggestion 与 about = 父派工；执行后产生 user 发起的调用', TODO, async () => {
  const h = await createJourneyHarness()
  try {
    const { room } = await openTaskRoom(h)
    const d = await sendAndDeliver(h, { roomId: room.room_id, clientMessageId: 'm', body: '@codex 实现', mentions: [CODEX], mode: 'implement' })
    await answerAndSettle(h, d.dispatch_id, '完成了，没给建议。')
    const item = attentionItemsOf(h, room.room_id).find(i => i.code === 'member_done_no_suggestion')
    assert.ok(item, '派生出 member_done_no_suggestion')
    const { attentionRowOf } = await attentionRows()
    const ask = askOf(attentionRowOf(item, rowContextOf(h, room.room_id)))
    assert.deepEqual([ask?.reason, ask?.about], ['no_suggestion', d.dispatch_id])
    llmOf(h).script({ action: 'done', reason: '无需下一步' })
    const { createActionRunner } = await actionModel()
    const out = await createActionRunner(coordinatorApiOf(h), newKey).run(`row:${item.sourceKey}`, ask as never)
    assert.equal(out.kind, 'ok')
    const calls = h.raw.store.list('coordinator_calls') as readonly { trigger: string; initiated_by: string }[]
    assert.ok(calls.some(c => c.trigger === 'no_suggestion' && c.initiated_by === 'user'))
  } finally { await h.close() }
})

test('J3.2 协调失败 → coordinator_failed 行的「再请一次」沿用失败那次的 trigger', TODO, async () => {
  const h = await createJourneyHarness()
  try {
    const { room } = await openTaskRoom(h)
    llmOf(h).script(undefined)
    const failed = await coordinatorApiOf(h).askCoordinator(room.room_id, { reason: 'user_asked', idempotencyKey: 'first' })
    assert.ok(!isRejected(failed) && failed.outcome === 'failed', '载体没调用工具 → 失败')
    const item = attentionItemsOf(h, room.room_id).find(i => i.code === 'coordinator_failed')
    assert.ok(item)
    const { attentionRowOf } = await attentionRows()
    const ask = askOf(attentionRowOf(item, rowContextOf(h, room.room_id)))
    assert.equal(ask?.reason, 'user_asked')
  } finally { await h.close() }
})

test('J3.3 协调形态卡头：切换本 Room 载体、再清除覆盖', TODO, async () => {
  const h = await createJourneyHarness()
  try {
    const { room } = await openTaskRoom(h)
    const { createActionRunner } = await actionModel()
    const runner = createActionRunner(coordinatorApiOf(h), newKey)
    assert.equal((await runner.run('carrier', { kind: 'set_carrier', roomId: room.room_id, comboRef: CLAUDE_REF })).kind, 'ok')
    assert.equal((h.raw.store.get('rooms', room.room_id) as { coordinator_combo_ref?: string }).coordinator_combo_ref, CLAUDE_REF)
    assert.equal((await runner.run('carrier', { kind: 'set_carrier', roomId: room.room_id, comboRef: null })).kind, 'ok')
    assert.equal((h.raw.store.get('rooms', room.room_id) as { coordinator_combo_ref?: string }).coordinator_combo_ref, undefined)
  } finally { await h.close() }
})
