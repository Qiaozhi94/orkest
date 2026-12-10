/**
 * F043 T903 [TEST] · 旅程 J3 旧工作不受影响（`US-003`、`AC-002`；`FR-001` 第 3 步、`DR-004`、`NFR-003`）。
 *
 * F043 之前形态的数据夹具：无项目任务 / 独立会话，已交付（`submitted_at` 非空）、派工无 `workspace_path`、作用域无 `scratch_path`。
 * 夹具造法：照常交付一次，再把那条派工的 `workspace_path` 与作用域的 `scratch_path` 去掉（等价于升级前写下的记录）。
 * 之后续派、新会话、转成任务后派工，一律在全局目录（夹具全局目录 `/repo`），不写任何新字段、不建草稿目录、不换会话。
 * 对照：作用域里只有仍在 `pending_start`（被取消）的派工时不算旧工作。
 *
 * 执行：`node --test tests/journeys/f043/j3-legacy.test.ts`
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { Dispatch, Room, Task } from '@qiaozhi/orkest-core-domain'

import { CLAUDE, CODEX, countingScratch, f043Journey, ok, taskScratch } from './harness.ts'
import type { F043Journey } from './harness.ts'

const GLOBAL = '/repo'

async function withJourney(run: (j: F043Journey, scratch: ReturnType<typeof countingScratch>) => Promise<void>): Promise<void> {
  const scratch = countingScratch()
  const j = await f043Journey({ scratch })
  try { await run(j, scratch) } finally { await j.close() }
}

/** 把一条派工改回 F043 之前的形态（没有 `workspace_path`）。 */
async function stripDispatch(j: F043Journey, dispatchId: string): Promise<void> {
  const { workspace_path: _w, ...rest } = j.reload(dispatchId) as Dispatch & { workspace_path?: string }
  await j.store.put('dispatches', rest as Dispatch)
}
async function stripTask(j: F043Journey, taskId: string): Promise<void> {
  const { scratch_path: _s, ...rest } = j.task(taskId)
  await j.store.put('tasks', rest as Task)
}
async function stripRoom(j: F043Journey, roomId: string): Promise<void> {
  const { scratch_path: _s, ...rest } = j.room(roomId)
  await j.store.put('rooms', rest as Room)
}

/** 旧任务夹具：交付并结算一条实现，再去掉新字段。 */
async function legacyTask(j: F043Journey): Promise<{ readonly taskId: string; readonly roomId: string; readonly first: Dispatch }> {
  const { task, room } = await j.newTask('F043 之前的任务')
  const first = await j.answered(room.room_id, 'm-1', [CODEX.comboRef])
  assert.ok(first.submitted_at !== undefined, '夹具：已越过 pending_start')
  await stripDispatch(j, first.dispatch_id)
  await stripTask(j, task.task_id)
  return { taskId: task.task_id, roomId: room.room_id, first: j.reload(first.dispatch_id) }
}

const noNewFields = (j: F043Journey, d: Dispatch, taskId: string | undefined): void => {
  assert.equal(d.workspace_path, undefined, '旧工作派工不写 workspace_path')
  if (taskId !== undefined) assert.equal(j.task(taskId).scratch_path, undefined, '旧任务不写 scratch_path')
}

test('J3.1 旧任务续派原成员：续接原会话，工作目录仍是全局目录，不写新字段（US-003 场景 1）', () => withJourney(async (j, scratch) => {
  const { taskId, roomId, first } = await legacyTask(j)
  const prepared = scratch.prepared.length
  const startsBefore = j.executors.calls.start.length
  const next = await j.delivered(roomId, 'm-2', [CODEX.comboRef])
  assert.equal(next.state, 'submitted', `${next.failure_code ?? ''} ${next.failure_detail ?? ''}`)
  assert.equal(j.exec(next.dispatch_id)?.executor_session_id, j.exec(first.dispatch_id)?.executor_session_id, '续接原会话')
  assert.equal(j.exec(next.dispatch_id)?.rotated_from_session_id, undefined, '不换会话')
  assert.equal(j.executors.calls.start.length, startsBefore)
  noNewFields(j, j.reload(next.dispatch_id), taskId)
  assert.equal(scratch.prepared.length, prepared, '不建草稿目录')
}))

test('J3.2 旧任务续派、进程已不在（升级重启后）：接管续接原会话，仍不写新字段', () => withJourney(async (j, scratch) => {
  const { taskId, roomId, first } = await legacyTask(j)
  const session = j.exec(first.dispatch_id)!.executor_session_id
  j.executors.setAlive(session, false)
  const prepared = scratch.prepared.length
  const next = await j.delivered(roomId, 'm-2', [CODEX.comboRef])
  assert.equal(next.state, 'submitted', `${next.failure_code ?? ''} ${next.failure_detail ?? ''}`)
  assert.ok(j.executors.calls.takeover.includes(session), '经接管续接')
  assert.equal(j.exec(next.dispatch_id)?.executor_session_id, session, '会话 id 不变')
  noNewFields(j, j.reload(next.dispatch_id), taskId)
  assert.equal(scratch.prepared.length, prepared)
}))

test('J3.3 旧任务新派另一位成员（新会话）：也在全局目录，不建草稿目录（US-003 场景 2）', () => withJourney(async (j, scratch) => {
  const { taskId, roomId } = await legacyTask(j)
  const prepared = scratch.prepared.length
  const d = await j.delivered(roomId, 'm-2', [CLAUDE.comboRef])
  assert.equal(d.state, 'submitted', `${d.failure_code ?? ''} ${d.failure_detail ?? ''}`)
  assert.equal(j.cwdOf(d.dispatch_id), GLOBAL, '新会话在全局目录')
  noNewFields(j, d, taskId)
  assert.equal(scratch.prepared.length, prepared, '不建草稿目录')
  assert.equal(scratch.dirs.has(taskScratch('/scratch', taskId)), true, '（夹具留下的目录不受影响）')
}))

test('J3.4 旧任务在另一个会话里派工：作用域按任务跨全部会话判定，仍是全局目录（FR-001 第 3 步）', () => withJourney(async (j, scratch) => {
  const { taskId } = await legacyTask(j)
  const prepared = scratch.prepared.length
  const other = ok(await j.lifecycle.startRoom({ taskId, body: '@claude 另开一个会话', mentions: [{ comboRef: CLAUDE.comboRef }], mode: 'implement', clientMessageId: 'c-x', idempotencyKey: 'room-x' }))
  assert.ok(other.send.ok, JSON.stringify(other.send))
  await j.elapse()
  const d = j.reload(other.send.dispatches[0]!.dispatch_id)
  assert.equal(d.state, 'submitted', `${d.failure_code ?? ''} ${d.failure_detail ?? ''}`)
  assert.equal(j.cwdOf(d.dispatch_id), GLOBAL)
  noNewFields(j, d, taskId)
  assert.equal(j.room(other.room.room_id).scratch_path, undefined)
  assert.equal(scratch.prepared.length, prepared)
}))

test('J3.5 旧独立会话：续派、新成员、转成任务后续派与新会话都在全局目录，不写新字段（US-003 场景 3）', () => withJourney(async (j, scratch) => {
  const started = ok(await j.lifecycle.startRoom({ body: '@codex 讨论', mentions: [{ comboRef: CODEX.comboRef }], mode: 'implement', clientMessageId: 'c-1', idempotencyKey: 'room-1' }))
  const roomId = started.room.room_id
  assert.ok(started.send.ok)
  await j.elapse()
  const first = await j.answer(started.send.dispatches[0]!.dispatch_id)
  await stripDispatch(j, first.dispatch_id)
  await stripRoom(j, roomId)
  const session = j.exec(first.dispatch_id)!.executor_session_id
  const prepared = scratch.prepared.length

  // 独立期续派。
  const again = await j.answered(roomId, 'm-2', [CODEX.comboRef])
  assert.equal(j.exec(again.dispatch_id)?.executor_session_id, session, '续接原会话')
  assert.equal(again.workspace_path, undefined)
  assert.equal(j.room(roomId).scratch_path, undefined, '旧会话不写 Room.scratch_path')
  // 独立期新成员。
  const fresh = await j.answered(roomId, 'm-3', [CLAUDE.comboRef])
  assert.equal(j.cwdOf(fresh.dispatch_id), GLOBAL)
  assert.equal(fresh.workspace_path, undefined)

  // 转成任务：新任务不写记录。
  const { task } = ok(await j.lifecycle.linkToNewTask({ roomId, goal: '旧会话转成的任务', idempotencyKey: 'link-1' }))
  assert.equal(j.task(task.task_id).scratch_path, undefined, '转成任务不随迁（会话没有记录）')
  // 转换后续派：同一会话、全局目录。
  const startsBefore = j.executors.calls.start.length
  const afterLink = await j.delivered(roomId, 'm-4', [CODEX.comboRef])
  assert.equal(afterLink.state, 'submitted', `${afterLink.failure_code ?? ''} ${afterLink.failure_detail ?? ''}`)
  assert.equal(j.exec(afterLink.dispatch_id)?.executor_session_id, session, '转成任务后续接原会话、不换会话')
  assert.equal(j.executors.calls.start.length, startsBefore)
  noNewFields(j, j.reload(afterLink.dispatch_id), task.task_id)
  // 转换后任务里新开会话：仍是全局目录（任务的派工含转换前会话里的旧派工）。
  const other = ok(await j.lifecycle.startRoom({ taskId: task.task_id, body: '@claude 新会话', mentions: [{ comboRef: CLAUDE.comboRef }], mode: 'implement', clientMessageId: 'c-2', idempotencyKey: 'room-2' }))
  assert.ok(other.send.ok, JSON.stringify(other.send))
  await j.elapse()
  const inOther = j.reload(other.send.dispatches[0]!.dispatch_id)
  assert.equal(inOther.state, 'submitted', `${inOther.failure_code ?? ''} ${inOther.failure_detail ?? ''}`)
  assert.equal(j.cwdOf(inOther.dispatch_id), GLOBAL)
  noNewFields(j, inOther, task.task_id)
  assert.equal(scratch.prepared.length, prepared, '全程不建草稿目录')
}))

test('J3.6 对照：作用域里只有仍在 pending_start（被撤回）的派工，不算旧工作——首次交付建草稿目录（FR-001 第 3 步「越过」的定义）', () => withJourney(async (j) => {
  const { task, room } = await j.newTask('撤回过一次')
  const r = await j.send(room.room_id, 'm-1')
  assert.ok(r.ok)
  ok(await j.dispatch.cancelPendingStart(r.dispatches[0]!.dispatch_id))
  await j.elapse()
  assert.equal(j.task(task.task_id).scratch_path, undefined)
  const d = await j.delivered(room.room_id, 'm-2')
  assert.equal(d.state, 'submitted', `${d.failure_code ?? ''} ${d.failure_detail ?? ''}`)
  assert.equal(d.workspace_path, taskScratch('/scratch', task.task_id))
  assert.equal(j.task(task.task_id).scratch_path, taskScratch('/scratch', task.task_id))
}))
