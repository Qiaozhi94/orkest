/**
 * T104 [TEST] · 旅程 J4：排期（spec FR-003；AC-003 / AC-005）。
 *
 * 可控时钟 + fixture 额度（沿用 F005 J3 的做法）：已排期行只有「取消」；到点 `recovered` → 提交；到点 `unreadable`
 * → 注明「额度读不出，由你判断」并给出 `quota_replan` 的协调入口；顺延 → 顺延行可取消。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  actionModel, advanceScheduleTo, answerAndSettle, attentionItemsOf, attentionRows, CODEX, CODEX_REF, coordinatorApiOf, createJourneyHarness, handoff,
  llmOf, onlyRecommendation, openTaskRoom, reload, rowContextOf, sendAndDeliver,
} from './helpers.ts'
import type { JourneyHarness } from './helpers.ts'

const TODO = {}
const T0 = Date.UTC(2026, 8, 23, 10, 0, 0)
const RESET_1 = T0 + 3_600_000
const RESET_2 = T0 + 7_200_000
const exhausted = (resetsAt: number) => [{ label: '5h', usedPercent: 100, resetsAt }]
let seq = 0
const newKey = () => `j4-${++seq}`

async function scheduled(h: JourneyHarness) {
  h.executor.setCapabilities('codex', { rate_limits: true } as never)
  h.executor.setRateLimits('codex', exhausted(RESET_1))
  const { room } = await openTaskRoom(h)
  // F033：讨论之后排期再实现在出边上（规划已并入实现，实现节点只允许交给检视）。
  const d = await sendAndDeliver(h, { roomId: room.room_id, clientMessageId: 'm', body: '@codex 讨论方案', mentions: [CODEX], mode: 'discuss' })
  await handoff(h, d.dispatch_id, { action: 'pause_until_quota', instruction: '给下一位成员的信息', combo_ref: CODEX_REF, mode: 'implement', reason: '额度用完了' })
  await answerAndSettle(h, d.dispatch_id, '计划好了。')
  return { room, rec: onlyRecommendation(h, d.dispatch_id) }
}

type RowAction = { label: string; action: { kind: string; reason?: string } }
const kinds = (row: { actions: readonly RowAction[] }) => row.actions.map(a => a.action.kind)

test('J4.1 已排期（未到点、无提醒）→ 排期行只有「取消」；取消后 outcome = rejected', TODO, async () => {
  const h = await createJourneyHarness()
  try {
    const { room, rec } = await scheduled(h)
    const { scheduledRowOf } = await attentionRows()
    const row = scheduledRowOf(reload(h, rec.dispatch_id))
    assert.deepEqual(kinds(row), ['cancel_schedule'])
    assert.doesNotMatch(row.text, /自动执行|自动提交/u)
    const { createActionRunner } = await actionModel()
    assert.equal((await createActionRunner(coordinatorApiOf(h), newKey).run(`sched:${rec.dispatch_id}`, row.actions[0]!.action as never)).kind, 'ok')
    assert.equal(reload(h, rec.dispatch_id).recommendation_outcome, 'rejected')
    assert.equal(attentionItemsOf(h, room.room_id).some(i => i.ref.id === rec.dispatch_id), false)
  } finally { await h.close() }
})

test('J4.2 到点且额度恢复 → 到点行「提交 / 算了」；提交进入启动窗口', TODO, async () => {
  const h = await createJourneyHarness()
  try {
    const { room, rec } = await scheduled(h)
    h.executor.setRateLimits('codex', [{ label: '5h', usedPercent: 10, resetsAt: RESET_2 }])
    await advanceScheduleTo(h, RESET_1)
    const item = attentionItemsOf(h, room.room_id).find(i => i.code === 'schedule_due')
    assert.ok(item)
    const { attentionRowOf } = await attentionRows()
    const row = attentionRowOf(item, rowContextOf(h, room.room_id))
    assert.deepEqual(kinds(row), ['confirm', 'cancel_schedule'])
    const { createActionRunner } = await actionModel()
    assert.equal((await createActionRunner(coordinatorApiOf(h), newKey).run(`row:${item.sourceKey}`, row.actions[0]!.action as never)).kind, 'ok')
    assert.equal(reload(h, rec.dispatch_id).state, 'pending_start')
  } finally { await h.close() }
})

test('J4.3 到点但额度读不出 → 注明「由你判断」，协调入口 reason = quota_replan、about = 该派工', TODO, async () => {
  const h = await createJourneyHarness()
  try {
    const { room, rec } = await scheduled(h)
    h.executor.setCapabilities('codex', { rate_limits: false } as never)
    await advanceScheduleTo(h, RESET_1)
    const item = attentionItemsOf(h, room.room_id).find(i => i.code === 'schedule_due')
    assert.ok(item, '额度读不出也照常到点提醒（F005 DQ-007）')
    const { attentionRowOf } = await attentionRows()
    const row = attentionRowOf(item, rowContextOf(h, room.room_id))
    assert.match(row.note ?? '', /额度读不出，由你判断/u)
    const ask = (row.actions as readonly RowAction[]).map(a => a.action).find(a => a.kind === 'ask') as { reason?: string; about?: string } | undefined
    assert.deepEqual([ask?.reason, ask?.about], ['quota_replan', rec.dispatch_id])
    llmOf(h).script({ action: 'done', reason: '等额度' })
    const { createActionRunner } = await actionModel()
    assert.equal((await createActionRunner(coordinatorApiOf(h), newKey).run(`row:${item.sourceKey}`, ask as never)).kind, 'ok')
    const calls = h.raw.store.list('coordinator_calls') as readonly { trigger: string }[]
    assert.ok(calls.some(c => c.trigger === 'quota_replan'))
  } finally { await h.close() }
})

test('J4.4 到点仍不足 → 顺延行可取消', TODO, async () => {
  const h = await createJourneyHarness()
  try {
    const { room } = await scheduled(h)
    h.executor.setRateLimits('codex', exhausted(RESET_2))
    await advanceScheduleTo(h, RESET_1)
    const item = attentionItemsOf(h, room.room_id).find(i => i.code === 'schedule_postponed')
    assert.ok(item)
    const { attentionRowOf } = await attentionRows()
    const row = attentionRowOf(item, rowContextOf(h, room.room_id))
    assert.deepEqual(kinds(row), ['cancel_schedule'])
    assert.match(row.text, /顺延/u)
  } finally { await h.close() }
})
