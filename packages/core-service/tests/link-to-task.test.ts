/**
 * F011 T018（`FR-004`、`DR-007`、`DR-008`、`IR-001`、`AC-004`、`AC-018`；design §5「转成任务阶段」）——`linkToNewTask`：
 * `create_task`（幂等键派生 task id、不建主 Room）→ `link_room`（条件写：Room 无 task_id 才写；已是本操作的任务则跳过；
 * 已是别的任务 → 操作 failed、room_not_independent）→ `commit_events`。同一 room id 进任务、历史原样、不回写派工；
 * 有在飞拒绝 in_flight；已关联别的任务 room_not_independent；同键重放 / 同键异参 / 双键并发。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { lifecycleOpIdOf } from '@qiaozhi/orkest-core-domain'
import type { Dispatch } from '@qiaozhi/orkest-core-domain'

import { CODEX } from './support/dispatch-harness.ts'
import { lifecycleHarness, ok, refused } from './support/lifecycle-harness.ts'
import type { LifecycleHarness } from './support/lifecycle-harness.ts'
import { answered, delivered } from './support/mode-harness.ts'

/** 一个独立会话 S，派过三条（都已结算）。 */
async function independent(x: LifecycleHarness): Promise<readonly Dispatch[]> {
  await x.addRoom('S', {}, true)
  const out: Dispatch[] = []
  for (const id of ['s-1', 's-2', 's-3']) out.push(await answered(x.h, id, 'discuss', `第 ${id} 轮。`, [CODEX.comboRef], { roomId: 'S' }))
  return out
}
const link = (x: LifecycleHarness, over: Record<string, unknown> = {}) => x.lifecycle.linkToNewTask({ roomId: 'S', goal: '把缓存层做完', idempotencyKey: 'l-1', ...over } as never)

test('转成任务：新建任务（不建主 Room）、同一 room id 进任务、linked_at；3 条派工与消息原样、不回写 task_id；事件 room_linked', async () => {
  const x = await lifecycleHarness()
  try {
    const before = await independent(x)
    const roomsBefore = x.h.f.store.list('rooms').length
    const { task, room } = ok(await link(x, { approvalTier: 'strict' }))
    assert.deepEqual([room.room_id, room.task_id, typeof room.linked_at], ['S', task.task_id, 'string'])
    assert.deepEqual([task.goal, task.lifecycle, task.approval_tier], ['把缓存层做完', 'open', 'strict'])
    assert.equal(x.h.f.store.list('rooms').length, roomsBefore, '不建主 Room')
    for (const d of before) assert.deepEqual(x.h.f.store.get('dispatches', d.dispatch_id), d, '派工原样、不回写')
    const ev = x.h.f.store.list('lifecycle_events').filter(e => e.kind === 'room_linked')
    assert.deepEqual(ev.map(e => [e.room_id, e.task_id, e.detail.task_id]), [['S', task.task_id, task.task_id]])
    assert.equal(x.h.f.store.get('operations', lifecycleOpIdOf('link_to_task', 'l-1'))?.state, 'settled')
  } finally { await x.h.f.close() }
})

test('有在飞拒绝 in_flight（零写入）；空目标 invalid_input；不存在 room_not_found；已结束 room_ended', async () => {
  const x = await lifecycleHarness()
  try {
    await x.addRoom('S', {}, true)
    await delivered(x.h, 's-1', 'discuss', [CODEX.comboRef], { roomId: 'S' })
    const r = refused(await link(x))
    assert.equal(r.code, 'in_flight')
    assert.match(r.message, /成员还在跑/u)
    assert.equal(x.h.f.store.list('tasks').length, 1, '没建任务')
    assert.equal(refused(await link(x, { goal: '  ', idempotencyKey: 'l-2' })).code, 'invalid_input')
    assert.equal(refused(await link(x, { roomId: 'nope', idempotencyKey: 'l-3' })).code, 'room_not_found')
    await x.addRoom('E', { state: 'ended', ended_at: x.h.f.now(), end_reason: 'user' }, true)
    assert.equal(refused(await link(x, { roomId: 'E', idempotencyKey: 'l-4' })).code, 'room_ended')
  } finally { await x.h.f.close() }
})

test('已关联到别的任务：room_not_independent；任务内的 Room 同样', async () => {
  const x = await lifecycleHarness()
  try {
    await independent(x)
    ok(await link(x))
    assert.equal(refused(await link(x, { idempotencyKey: 'l-2' })).code, 'room_not_independent')
    assert.equal(refused(await link(x, { roomId: x.h.room.room_id, idempotencyKey: 'l-3' })).code, 'room_not_independent')
  } finally { await x.h.f.close() }
})

test('同键重放返回同一任务与 Room；同键异参 idempotency_conflict；双键并发只有一个成功', async () => {
  const x = await lifecycleHarness()
  try {
    await independent(x)
    const [a, b] = await Promise.all([link(x), link(x, { idempotencyKey: 'l-other', goal: '别的目标' })])
    const okOnes = [a, b].filter(r => !('code' in r))
    assert.equal(okOnes.length, 1, '双键并发只有一个成功')
    const loser = [a, b].find(r => 'code' in r) as { code: string }
    assert.ok(['scope_closing', 'room_not_independent'].includes(loser.code), loser.code)
    const winnerKey = 'code' in a ? 'l-other' : 'l-1'
    const winnerGoal = 'code' in a ? '别的目标' : '把缓存层做完'
    const first = ok(await link(x, { idempotencyKey: winnerKey, goal: winnerGoal }))
    assert.equal(first.room.room_id, 'S')
    assert.equal(x.h.f.store.list('tasks').length, 2, '重放不再建任务')
    assert.equal(refused(await link(x, { idempotencyKey: winnerKey, goal: '改了目标' })).code, 'idempotency_conflict')
  } finally { await x.h.f.close() }
})

test('转换后：独立会话出现在任务列表、派工按有效任务归属（不回写也能按任务取数）', async () => {
  const x = await lifecycleHarness()
  try {
    const [d] = await independent(x)
    const { task } = ok(await link(x))
    const { capabilityDispatchesOf } = await import('../src/capability-read.ts')
    assert.ok(capabilityDispatchesOf(x.h.f.store, task.task_id).some(v => v.dispatchId === d!.dispatch_id))
    assert.equal(x.h.f.store.get('dispatches', d!.dispatch_id)?.task_id, undefined)
  } finally { await x.h.f.close() }
})
