/**
 * F011 T020（`IR-003`、`IR-004`、`TR-002`、`AC-002`；design §4 投影接口）——会话列表行与 roomView 的生命周期扩展（只读投影）。
 *
 * RoomListRow：独立与任务 Room（含已归档任务的 Room，UI 自己按 taskLifecycle 过滤），行上有有效任务、任务标题与生命周期、
 * 最近执行组合（组合快照的显示名，不含待确认推荐）、最近活动、在飞、状态与结束原因、作用域正在处理的动作；按最近活动降序。
 * roomView 扩展：与本 Room 相关的生命周期事件（本 Room 的 + 现属任务的任务级事件）、任务生命周期摘要、同任务的会话、正在处理的动作。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { roomLifecycleViewOf, roomListOf } from '../src/room-list.ts'
import { CLAUDE, CODEX } from './support/dispatch-harness.ts'
import { lifecycleHarness, ok } from './support/lifecycle-harness.ts'
import { answered, delivered, executionOf } from './support/mode-harness.ts'

test('RoomListRow：独立 / 任务 / 已归档任务的会话都在；有效任务、标题、最近组合、在飞、状态；按最近活动降序', async () => {
  const x = await lifecycleHarness()
  try {
    await answered(x.h, 'm-1', 'implement', '写好了。')
    await x.propose()
    await x.addRoom('S', { title: '独立讨论' }, true)
    x.h.f.tick()
    await delivered(x.h, 's-1', 'discuss', [CLAUDE.comboRef], { roomId: 'S' })
    const rows = roomListOf(x.h.f.store)
    assert.deepEqual(rows.map(r => r.roomId), ['S', x.h.room.room_id], '最近活动在前')
    const solo = rows[0]!
    assert.deepEqual([solo.taskId, solo.taskTitle, solo.taskLifecycle, solo.inFlight, solo.state, solo.lastCombo?.comboRef, solo.lastCombo?.label], [undefined, undefined, undefined, true, 'active', CLAUDE.comboRef, CLAUDE.comboLabel])
    const main = rows[1]!
    assert.deepEqual([main.taskId, main.taskTitle, main.taskLifecycle, main.inFlight], [x.h.task.task_id, '把 README 的安装段补全', 'open', false])
    assert.equal(main.lastCombo?.comboRef, CODEX.comboRef, '待确认推荐不算最近执行组合')
    assert.equal(main.closing, undefined)
  } finally { await x.h.f.close() }
})

test('RoomListRow：转成任务的会话带有效任务；任务归档后行仍在、标 archived；正在关闭时带 closing；结束的会话写结束原因', async () => {
  const x = await lifecycleHarness()
  try {
    await x.addRoom('S', {}, true)
    const { task } = ok(await x.lifecycle.linkToNewTask({ roomId: 'S', goal: '缓存层\n细节', idempotencyKey: 'l' }))
    const linked = roomListOf(x.h.f.store).find(r => r.roomId === 'S')!
    assert.deepEqual([linked.taskId, linked.taskTitle], [task.task_id, '缓存层'])
    await x.h.f.store.put('operations', { operation_id: 'opl_h', kind: 'lifecycle', state: 'pending', phase: 'closing', created_at: x.h.f.now(), intent: { action: 'close', scope: { taskId: x.h.task.task_id }, request: {}, targets: {} } })
    assert.deepEqual(roomListOf(x.h.f.store).find(r => r.roomId === x.h.room.room_id)?.closing, { action: 'close' })
    await x.h.f.store.put('operations', { ...x.h.f.store.get('operations', 'opl_h')!, state: 'failed', outcome: 'x', settled_at: x.h.f.now() })
    const fp = ok(await x.lifecycle.previewWindDown({ scope: { taskId: x.h.task.task_id }, action: 'archive' })).fingerprint
    ok(await x.lifecycle.archiveTask({ taskId: x.h.task.task_id, fingerprint: fp, idempotencyKey: 'a' }))
    const archived = roomListOf(x.h.f.store).find(r => r.roomId === x.h.room.room_id)!
    assert.deepEqual([archived.taskLifecycle, archived.state, archived.endReason], ['archived', 'ended', 'task_lifecycle'])
  } finally { await x.h.f.close() }
})

test('F044：实时活动只计入最近观测为 running 的已交付派工', async () => {
  const x = await lifecycleHarness()
  try {
    const store = x.h.f.store
    const roomId = x.h.room.room_id
    const unknown = await delivered(x.h, 'unknown', 'implement', [CODEX.comboRef])
    const unknownExecution = executionOf(x.h, unknown.dispatch_id)!
    await store.put('executions', { ...unknownExecution, observed_state: 'unknown' })
    const row = () => roomListOf(store).find(r => r.roomId === roomId)!
    assert.equal(row().inFlight, true)
    assert.equal(row().hasRunningExecution, false)
    x.h.f.tick()
    const running = await delivered(x.h, 'running', 'implement', [CLAUDE.comboRef])
    const runningExecution = executionOf(x.h, running.dispatch_id)!
    await store.put('executions', { ...runningExecution, observed_state: 'running' })
    assert.equal(row().hasRunningExecution, true)
    assert.equal(row().latestDispatchId, running.dispatch_id)
    await store.put('executions', { ...runningExecution, observed_state: 'waiting_input' })
    assert.equal(row().hasRunningExecution, false)
  } finally { await x.h.f.close() }
})

test('项目交付按引用去重，保留同名文件，排除其他任务、会话与能力', async () => {
  const x = await lifecycleHarness()
  try {
    const { store } = x.h.f
    const dispatch = await delivered(x.h, 'files', 'implement', [CODEX.comboRef])
    const file = {
      task_id: x.h.task.task_id, room_id: x.h.room.room_id, dispatch_id: dispatch.dispatch_id,
      kind: 'file', title: 'result.md', owner_capability: 'artifact', created_at: dispatch.created_at,
    }
    for (const [id, target] of [['latest', 'a@2'], ['old', 'a@1'], ['other', 'b@1']] as const) {
      await store.put('outputs', { ...file, id, target_ref: 'artifact:' + target })
    }
    await store.put('outputs', { ...file, id: 'foreign', target_ref: 'artifact:a@3', task_id: 'foreign' })
    await store.put('outputs', { ...file, id: 'misplaced', target_ref: 'artifact:a@4', room_id: 'other' })
    await store.put('outputs', { ...file, id: 'external', target_ref: 'external:a@1', owner_capability: 'external' })
    const row = roomListOf(store).find(r => r.roomId === file.room_id)
    assert.deepEqual(row?.recentOutputs?.map(o => [o.id, o.revision]), [['latest', 2], ['other', 1]])
  } finally { await x.h.f.close() }
})

test('roomView 扩展：本 Room 的事件 + 现属任务的任务级事件（不含别的会话的）；任务生命周期摘要；同任务会话按创建排；正在处理的动作', async () => {
  const x = await lifecycleHarness()
  try {
    x.h.f.tick()
    await x.addRoom('R2')
    const fp = ok(await x.lifecycle.previewWindDown({ scope: { roomId: 'R2' }, action: 'end_room' })).fingerprint
    ok(await x.lifecycle.endRoom({ roomId: 'R2', fingerprint: fp, idempotencyKey: 'e' }))
    const { TaskService } = await import('../src/logic.ts')
    ok(await new TaskService(x.h.f).setGoal(x.h.task.task_id, '新目标', 1))
    const view = roomLifecycleViewOf(x.h.f.store, x.h.room.room_id)
    assert.deepEqual(view.lifecycleEvents.map(e => e.kind), ['goal_changed'], 'R2 的结束事件不进主会话的时间线')
    assert.deepEqual(roomLifecycleViewOf(x.h.f.store, 'R2').lifecycleEvents.map(e => e.kind).sort(), ['goal_changed', 'room_ended'])
    assert.deepEqual(view.taskLifecycle, { lifecycle: 'open', goalRevision: 2 })
    assert.deepEqual(view.taskRooms.map(r => [r.roomId, r.state, r.endReason]), [[x.h.room.room_id, 'active', undefined], ['R2', 'ended', 'user']])
    assert.equal(view.closing, undefined)
    await x.addRoom('S', {}, true)
    const solo = roomLifecycleViewOf(x.h.f.store, 'S')
    assert.deepEqual([solo.taskLifecycle, solo.taskRooms, solo.lifecycleEvents], [undefined, [], []])
  } finally { await x.h.f.close() }
})
