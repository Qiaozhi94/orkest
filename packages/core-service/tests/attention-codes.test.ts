/**
 * F005 T024 / UX-001 / UX-002 / AC-005 / AC-011 — 投影服务里的派生提醒（`orkestProjection.attention` 与任务列表）。
 *
 * 服务层串起来看：成员不给建议 → member_done_no_suggestion（CLI 未接受 handoff 时注明原因）；给了建议 → recommendation_pending，
 * 确认后消失；任务列表 needsAttention / attentionDispatchId 取合并后的第一条；proposed 不改变任务状态。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { hostToolsAvailabilityEvent } from '@qiaozhi/orkest-contracts'
import { executionIdOf } from '@qiaozhi/orkest-core-domain'

import { CoordinatorService, ProjectionService } from '../src/logic.ts'
import { CLAUDE, DEFAULT_FACTS, at, dispatchHarness } from './support/dispatch-harness.ts'
import { delivered, executionOf, reload } from './support/mode-harness.ts'

async function harness() {
  const h = await dispatchHarness({ f005: { facts: () => DEFAULT_FACTS } })
  const projection = new ProjectionService({ store: h.f.store, readSessionEvents: h.executors.readSessionEvents, now: () => Date.parse(h.f.now()) })
  const coordinator = new CoordinatorService({ ...h.f, comboFacts: async () => DEFAULT_FACTS }, h.dispatch)
  return { h, projection, coordinator }
}

type H = Awaited<ReturnType<typeof dispatchHarness>>
async function finish(h: H, dispatchId: string): Promise<void> {
  const exec = executionOf(h, dispatchId)!
  h.executors.writeTurn(exec.executor_session_id, exec.execution_id, 'completed', '好了。')
  await h.emit(exec.executor_session_id, { kind: 'turn_completed', ...at() })
  await h.dispatch.idle()
}

test('没给建议 → member_done_no_suggestion；本次执行 CLI 未接受 handoff 时文案注明原因；任务列表需要介入', async () => {
  const { h, projection } = await harness()
  try {
    const d = await delivered(h, 'm-1', 'implement')
    const exec = executionOf(h, d.dispatch_id)!
    await h.emit(exec.executor_session_id, { ...hostToolsAvailabilityEvent({ available: [], reason: 'cli_rejected' }), ...at() })
    await finish(h, d.dispatch_id)
    const [item] = projection.attention(h.room.room_id)
    assert.deepEqual([item?.code, item?.sourceKey, item?.ref], ['member_done_no_suggestion', `done:${d.dispatch_id}`, { kind: 'dispatch', id: d.dispatch_id }])
    assert.match(item!.summary, /CLI 未接受 handoff/u)
    const row = projection.taskList()[0]!
    assert.deepEqual([row.status, row.needsAttention, row.attentionDispatchId], ['completed', true, d.dispatch_id])
  } finally { await h.f.close() }
})

test('给了建议 → recommendation_pending（ref 指向推荐派工）、proposed 不改任务状态；确认后提醒消失', async () => {
  const { h, projection, coordinator } = await harness()
  try {
    const d = await delivered(h, 'm-1', 'implement')
    await h.executors.hostToolRegistration!.onCall({ executionId: executionIdOf(d.dispatch_id), toolName: 'handoff', callSeq: 1, args: { action: 'next_member', instruction: '给下一位成员的信息', combo_ref: CLAUDE.comboRef, mode: 'verify', reason: 'r' }, via: 'callback' })
    await finish(h, d.dispatch_id)
    const rec = h.f.store.list('dispatches').find(x => x.parent_dispatch_id === d.dispatch_id)!
    assert.deepEqual(projection.attention(h.room.room_id).map(i => [i.code, i.ref.id]), [['recommendation_pending', rec.dispatch_id]])
    assert.equal(projection.taskList()[0]!.status, 'completed', 'proposed 不算在飞')
    assert.equal(projection.roomTimeline(h.room.room_id).find(f => f.sourceKey === `dispatch:${rec.dispatch_id}:proposed`)?.recommendation?.detail.rule, 'member_handoff')
    const confirmed = await coordinator.confirm(rec.dispatch_id, { idempotencyKey: 'c' })
    assert.ok(!('ok' in confirmed))
    assert.equal(reload(h, rec.dispatch_id).state, 'pending_start')
    assert.deepEqual(projection.attention(h.room.room_id), [])
  } finally { await h.f.close() }
})
