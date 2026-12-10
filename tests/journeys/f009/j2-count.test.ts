/**
 * T102 [TEST] · 旅程 J2：计数（spec US-002；AC-004；FR-004 / IR-003）。
 *
 * 多条提醒（含同一 `source_key` 出现两次的情形由纯函数测试覆盖）与多任务并存时，任务列表行的 `attentionCount`
 * 等于该任务提醒的不同 `source_key` 个数；拒绝推荐后减一；重启前后一致；「下一步」取 F005 固定定序的第一条。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  answerAndSettle, CLAUDE_REF, CODEX, coordinatorApiOf, createJourneyHarness, domain, handoff, onlyRecommendation, openTaskRoom, sendAndDeliver,
} from './helpers.ts'
import type { JourneyHarness } from './helpers.ts'

type Row = { taskId: string; attentionCount?: number; needsAttention: boolean }
const rowOf = (h: JourneyHarness, taskId: string) => (h.raw.projection.taskList() as readonly Row[]).find(r => r.taskId === taskId)

async function taskWithRecommendation(h: JourneyHarness, goal: string) {
  const { task, room } = await openTaskRoom(h, goal)
  const impl = await sendAndDeliver(h, { roomId: room.room_id, clientMessageId: `m-${goal}`, body: '@codex 实现', mentions: [CODEX], mode: 'implement' })
  await handoff(h, impl.dispatch_id, { action: 'next_member', instruction: '给下一位成员的信息', combo_ref: CLAUDE_REF, mode: 'verify', reason: '验证' })
  await answerAndSettle(h, impl.dispatch_id, '好了。')
  return { task, room, rec: onlyRecommendation(h, impl.dispatch_id) }
}

test('J2.1 两个任务并存：有推荐的任务 attentionCount = 不同 source_key 个数，另一个为 0', async () => {
  const h = await createJourneyHarness()
  try {
    const a = await taskWithRecommendation(h, '任务 A')
    const b = await openTaskRoom(h, '任务 B')
    const keys = new Set(h.raw.projection.attention(a.room.room_id).map(i => i.sourceKey))
    assert.ok(keys.size >= 1)
    assert.equal(rowOf(h, a.task.task_id)?.attentionCount, keys.size)
    assert.equal(rowOf(h, a.task.task_id)?.needsAttention, true)
    assert.equal(rowOf(h, b.task.task_id)?.attentionCount, 0)
    assert.equal(rowOf(h, b.task.task_id)?.needsAttention, false)
  } finally { await h.close() }
})

test('J2.2 拒绝推荐后计数减一；重启前后一致', async () => {
  let h = await createJourneyHarness()
  try {
    const a = await taskWithRecommendation(h, '任务 A')
    const before = rowOf(h, a.task.task_id)?.attentionCount ?? -1
    assert.ok(before >= 1, '前提：拒绝前至少一条提醒')
    // F009-CODE-011：先在计数非零时重启比一次——计数归零后才重启，「重启丢光提醒」也会通过。
    h = await h.restart()
    assert.equal(rowOf(h, a.task.task_id)?.attentionCount, before, '只用持久字段派生：非零计数重启一致')
    await coordinatorApiOf(h).reject(a.rec.dispatch_id)
    const after = rowOf(h, a.task.task_id)?.attentionCount
    assert.equal(after, before - 1)
    h = await h.restart()
    assert.equal(rowOf(h, a.task.task_id)?.attentionCount, after, '拒绝之后重启同样一致')
  } finally { await h.close() }
})

test('J2.3 下一步取 F005 固定定序的第一条，其余计入剩余条数', async () => {
  const h = await createJourneyHarness()
  try {
    const a = await taskWithRecommendation(h, '任务 A')
    const items = h.raw.projection.attention(a.room.room_id)
    const { nextStepOf } = await domain()
    const next = nextStepOf(items)
    assert.equal(next.first?.sourceKey, items[0]?.sourceKey, '投影已按固定顺序给出，第一条即下一步')
    assert.equal(next.rest, new Set(items.map(i => i.sourceKey)).size - 1)
  } finally { await h.close() }
})
