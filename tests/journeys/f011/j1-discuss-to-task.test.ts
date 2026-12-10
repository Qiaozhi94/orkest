/**
 * F011 T101 [TEST] 旅程 J1（`US-002`、`AC-004`、`AC-013`）：独立讨论 → 转成任务 → 实现。
 *
 * 独立会话里先派一条实现、落两条待确认推荐 → 转成任务（严格档）→ 同一 room id 进任务、派工记录不回写 → 确认其中一条推荐：
 * 按新任务的审批档交付（交付开始冻结），它的提交让另一条独立期推荐即时过期 → 在同一会话派检视：缺省对象取到独立期的实现回答 →
 * 能力视图按任务列出含独立期派工 → 任务列表多一个任务、主会话就是这个会话。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { capabilityDispatchesOf } from '../../../packages/core-service/src/capability-read.ts'
import { answerAndSettle, CODEX, reload, sendAndDeliver } from '../f004/helpers.ts'
import { CLAUDE_REF } from '../f005/helpers.ts'
import { createF011Journey, ok } from './harness.ts'

test('J1：独立讨论 → 转成任务 → 实现：推荐按新任务档交付并让旧推荐过期、装配含独立期回答、能力视图按任务列出', async () => {
  const j = await createF011Journey()
  try {
    const { h, lifecycle } = j
    // 独立会话：首条消息建 Room 与派工。
    const started = ok(await lifecycle.startRoom({ body: '@codex 先把缓存草稿写出来', mentions: [CODEX], mode: 'implement', clientMessageId: 'c-1', idempotencyKey: 'room-1' }))
    const roomId = started.room.room_id
    assert.equal(started.room.task_id, undefined)
    assert.ok(started.send.ok)
    await h.elapseStartWindow()
    const draft = started.send.ok ? started.send.dispatches[0]! : undefined
    await answerAndSettle(h, draft!.dispatch_id, '缓存草稿写好了。')
    // 独立期的两条待确认推荐。
    const propose = async (sourceId: string) => ok(await h.raw.dispatch.propose({
      roomId, origin: 'member_recommended', sourceId, comboRef: CLAUDE_REF, mode: 'implement', instruction: '接着实现',
      recommendation: { source: 'member', suggestion_id: sourceId, action: 'next_member', rule: 'member_handoff', reason: '做完了' },
    }))
    const recA = await propose('hs-a')
    const recB = await propose('hs-b')
    assert.deepEqual([recA.task_id, recB.task_id], [undefined, undefined])

    // 转成任务（严格档）：同一 room id，派工不回写。
    const { task, room } = ok(await lifecycle.linkToNewTask({ roomId, goal: '把缓存层做完', approvalTier: 'strict', idempotencyKey: 'link-1' }))
    assert.deepEqual([room.room_id, room.task_id], [roomId, task.task_id])
    assert.equal(reload(h, draft!.dispatch_id).task_id, undefined, 'DR-007：不回写')

    // 确认独立期推荐 A：按新任务的严格档交付；它的提交让推荐 B 即时过期。
    ok(await h.raw.coordinator.confirm(recA.dispatch_id, { idempotencyKey: 'confirm-a' }))
    await h.elapseStartWindow()
    assert.deepEqual([reload(h, recA.dispatch_id).state, reload(h, recA.dispatch_id).approval_tier_snapshot], ['submitted', 'strict'])
    assert.deepEqual([reload(h, recB.dispatch_id).state, reload(h, recB.dispatch_id).recommendation_outcome], ['cancelled', 'expired'])

    // 同一会话派检视：缺省对象取到独立期的实现回答（装配按有效任务取范围）。
    await answerAndSettle(h, recA.dispatch_id, '实现完了。')
    // 检视归入被检视派工所在的实例（输入框「归入」的选择；独立期的实现与确认的推荐各是一个开发实例）。
    const instance = reload(h, draft!.dispatch_id).behavior_combo_instance_id
    const review = await sendAndDeliver(h, {
      roomId, clientMessageId: 'rv', body: '@codex 检视草稿', mentions: [CODEX], mode: 'verify', subjectDispatchId: draft!.dispatch_id,
      ...(instance === undefined ? {} : { comboInstanceId: instance }),
    } as never)
    assert.ok(review.context_refs?.some(r => r.kind === 'answer' && r.id === draft!.dispatch_id && r.role === 'result'), JSON.stringify(review.context_refs))

    // 能力视图按任务列出（含独立期派工），任务列表多一个任务、主会话就是这个会话。
    const listed = capabilityDispatchesOf(h.raw.store, task.task_id)
    assert.ok(listed.some(v => v.dispatchId === draft!.dispatch_id && v.taskId === task.task_id))
    const row = h.projection.taskList().find(r => r.taskId === task.task_id)
    assert.equal(row?.roomId, roomId)
  } finally { await j.close() }
})
