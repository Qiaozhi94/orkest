/**
 * F043 T902 [TEST] · 旅程 J2 独立会话与转成任务（`US-002`、`AC-003`；`FR-002` / `DR-002`）。
 *
 * 独立会话首次派工 → 会话自己的草稿目录（`room-<room_id>`）；成员写文件 → 转成任务：新任务记录同一路径 →
 * 续派同一成员续用原会话（会话 id 不变、不触发「工作目录改变」换新会话）、读得到转换前写的文件 → 任务里新开会话派工也在同一目录。
 * 草稿端口真实落盘（根在临时目录下）。
 *
 * 执行：`node --test tests/journeys/f043/j2-room-to-task.test.ts`
 */
import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { createScratchPort } from '../../../packages/core-service/src/scratch-port.ts'
import { CLAUDE, CODEX, f043Journey, ok, roomScratch, taskScratch } from './harness.ts'
import type { F043Journey } from './harness.ts'

async function withJourney(run: (j: F043Journey, root: string) => Promise<void>): Promise<void> {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'f043-j2-')))
  const root = join(base, 'scratch')
  const j = await f043Journey({ scratch: createScratchPort(() => ({ ok: true, path: root })), fallbackWorkspace: join(base, 'global') })
  try { await run(j, root) } finally { await j.close(); rmSync(base, { recursive: true, force: true }) }
}

test('J2.1 独立会话首次派工用会话自己的草稿目录（US-002 场景 1）', () => withJourney(async (j, root) => {
  const started = ok(await j.lifecycle.startRoom({ body: '@codex 先写个草稿', mentions: [{ comboRef: CODEX.comboRef }], mode: 'implement', clientMessageId: 'c-1', idempotencyKey: 'room-1' }))
  assert.equal(started.room.task_id, undefined, '独立会话')
  assert.ok(started.send.ok, JSON.stringify(started.send))
  await j.elapse()
  const d = j.reload(started.send.dispatches[0]!.dispatch_id)
  const dir = roomScratch(root, started.room.room_id)
  assert.equal(d.state, 'submitted', `${d.failure_code ?? ''} ${d.failure_detail ?? ''}`)
  assert.equal(j.room(started.room.room_id).scratch_path, dir, '会话记录自己的草稿目录')
  assert.equal(d.workspace_path, dir)
  assert.equal(j.cwdOf(d.dispatch_id), dir)
  assert.ok(statSync(dir).isDirectory())
  assert.ok(j.executors.calls.start.every(c => c.workspace !== j.fallbackWorkspace), '不落全局目录')
}))

test('J2.2 转成任务：任务记录同一路径；续派同一成员续用原会话、读得到转换前的文件；任务内新会话同目录（US-002 场景 2、3，FR-002）', () => withJourney(async (j, root) => {
  const started = ok(await j.lifecycle.startRoom({ body: '@codex 写缓存草稿', mentions: [{ comboRef: CODEX.comboRef }], mode: 'implement', clientMessageId: 'c-1', idempotencyKey: 'room-1' }))
  const roomId = started.room.room_id
  assert.ok(started.send.ok)
  await j.elapse()
  const first = await j.answer(started.send.dispatches[0]!.dispatch_id, '草稿写好了。')
  const dir = roomScratch(root, roomId)
  assert.equal(first.workspace_path, dir)
  j.memberWrites(first.dispatch_id, 'cache-draft.md', '转换前写的草稿\n')
  const firstSession = j.exec(first.dispatch_id)?.executor_session_id
  assert.ok(firstSession)

  // 转成任务：同一 room id，新任务记录会话的草稿目录。
  const { task, room } = ok(await j.lifecycle.linkToNewTask({ roomId, goal: '把缓存层做完', idempotencyKey: 'link-1' }))
  assert.deepEqual([room.room_id, room.task_id], [roomId, task.task_id])
  assert.equal(j.task(task.task_id).scratch_path, dir, '任务随迁会话的草稿目录（不是 task-<id> 的新目录）')
  assert.notEqual(dir, taskScratch(root, task.task_id))

  // 续派同一成员：续用原会话，工作目录不变，读得到转换前写的文件。
  const startsBefore = j.executors.calls.start.length
  const next = await j.delivered(roomId, 'm-2', [CODEX.comboRef])
  assert.equal(next.state, 'submitted', `${next.failure_code ?? ''} ${next.failure_detail ?? ''}`)
  assert.equal(j.exec(next.dispatch_id)?.executor_session_id, firstSession, '会话 id 不变（不换新会话）')
  assert.equal(j.exec(next.dispatch_id)?.rotated_from_session_id, undefined, '没有换会话')
  assert.equal(j.executors.calls.start.length, startsBefore, '没有重新拉起进程')
  assert.equal(next.workspace_path, dir, '工作目录不变')
  assert.equal(j.memberReads(next.dispatch_id, 'cache-draft.md'), '转换前写的草稿\n')

  // 任务里新开另一个会话派工：该会话的成员也用同一个草稿目录（任务内会话不另建 room-<id> 目录）。
  const other = ok(await j.lifecycle.startRoom({ taskId: task.task_id, body: '@claude 检查草稿', mentions: [{ comboRef: CLAUDE.comboRef }], mode: 'implement', clientMessageId: 'c-2', idempotencyKey: 'room-2' }))
  assert.equal(other.room.task_id, task.task_id)
  assert.ok(other.send.ok, JSON.stringify(other.send))
  await j.elapse()
  const inOther = j.reload(other.send.dispatches[0]!.dispatch_id)
  assert.equal(inOther.state, 'submitted', `${inOther.failure_code ?? ''} ${inOther.failure_detail ?? ''}`)
  assert.equal(inOther.workspace_path, dir, '任务内新会话同目录')
  assert.equal(j.cwdOf(inOther.dispatch_id), dir)
  assert.equal(j.memberReads(inOther.dispatch_id, 'cache-draft.md'), '转换前写的草稿\n')
  assert.equal(j.room(other.room.room_id).scratch_path, undefined, '任务里的会话不写 Room.scratch_path（DR-002）')
  assert.equal(j.task(task.task_id).scratch_path, dir, '任务记录不改写')
}))

test('J2.3 尚未派工的独立会话转成任务：新任务不写记录，此后按新任务首次派工建 task-<id> 目录（FR-002 后半）', () => withJourney(async (j, root) => {
  // 首条消息被撤回（pending_start 取消）：会话没有越过 pending_start 的派工、也没有草稿目录。
  const started = ok(await j.lifecycle.startRoom({ body: '@codex 等等', mentions: [{ comboRef: CODEX.comboRef }], mode: 'implement', clientMessageId: 'c-1', idempotencyKey: 'room-1' }))
  assert.ok(started.send.ok)
  ok(await j.dispatch.cancelPendingStart(started.send.dispatches[0]!.dispatch_id))
  await j.elapse()
  assert.equal(j.room(started.room.room_id).scratch_path, undefined)
  const { task } = ok(await j.lifecycle.linkToNewTask({ roomId: started.room.room_id, goal: '还没开工', idempotencyKey: 'link-1' }))
  assert.equal(j.task(task.task_id).scratch_path, undefined, '会话没记录时新任务不写')
  const d = await j.delivered(started.room.room_id, 'm-2')
  assert.equal(d.state, 'submitted', `${d.failure_code ?? ''} ${d.failure_detail ?? ''}`)
  assert.equal(d.workspace_path, taskScratch(root, task.task_id), '按 FR-001 第 4 步：新工作、任务键')
  assert.equal(j.task(task.task_id).scratch_path, taskScratch(root, task.task_id))
}))
