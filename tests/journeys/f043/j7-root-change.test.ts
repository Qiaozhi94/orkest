/**
 * F043 T908 [TEST] · 旅程 J7 改草稿根（`AC-010`；`IR-003`、`FR-004`、spec §3 边界「scratchRoot 配置改了」）。
 *
 * - 改 `scratchRoot` 之后，已记录草稿目录的任务与独立会话：续派与新会话仍在原目录（记录值优先于派生值）；
 *   之后首次派工的新任务 / 新会话在新根下。
 * - `scratchRoot` 生效与缺省：配置了取配置值；留空取 profile 数据根下的 `orkest/scratch`（真实落盘，端口现读根）。
 *
 * 执行：`node --test tests/journeys/f043/j7-root-change.test.ts`
 */
import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { createScratchPort, scratchRootOf } from '../../../packages/core-service/src/scratch-port.ts'
import { fakeScratch } from '../../../packages/core-service/tests/support/fake-scratch.ts'
import { CLAUDE, CODEX, f043Journey, ok, roomScratch, taskScratch } from './harness.ts'

test('J7.1 改根之后：已记录的任务续派、新会话仍在原目录；新任务在新根下', async () => {
  const scratch = fakeScratch('/scratch-old')
  const j = await f043Journey({ scratch })
  try {
    const a = await j.newTask('改根之前')
    const first = await j.answered(a.room.room_id, 'm-1', [CODEX.comboRef])
    const old = taskScratch('/scratch-old', a.task.task_id)
    assert.equal(first.workspace_path, old)

    scratch.setRoot('/scratch-new')

    // 续派原成员：原会话、原目录。
    const again = await j.answered(a.room.room_id, 'm-2', [CODEX.comboRef])
    assert.equal(again.state, 'settled', `${again.failure_code ?? ''} ${again.failure_detail ?? ''}`)
    assert.equal(j.exec(again.dispatch_id)?.executor_session_id, j.exec(first.dispatch_id)?.executor_session_id, '不换会话')
    assert.equal(again.workspace_path, old)
    // 同任务新成员：原目录。
    const fresh = await j.delivered(a.room.room_id, 'm-3', [CLAUDE.comboRef])
    assert.equal(fresh.workspace_path, old)
    assert.equal(j.cwdOf(fresh.dispatch_id), old)
    // 同任务另开会话：原目录。
    const other = ok(await j.lifecycle.startRoom({ taskId: a.task.task_id, body: '@claude 另一个会话', mentions: [{ comboRef: CLAUDE.comboRef }], mode: 'implement', clientMessageId: 'c-x', idempotencyKey: 'room-x' }))
    assert.ok(other.send.ok)
    await j.elapse()
    assert.equal(j.reload(other.send.dispatches[0]!.dispatch_id).workspace_path, old)
    assert.equal(j.task(a.task.task_id).scratch_path, old, '记录不改写')

    // 新任务：新根。
    const b = await j.newTask('改根之后')
    const db = await j.delivered(b.room.room_id, 'b-1')
    assert.equal(db.workspace_path, taskScratch('/scratch-new', b.task.task_id))
    assert.equal(j.task(b.task.task_id).scratch_path, taskScratch('/scratch-new', b.task.task_id))
  } finally { await j.close() }
})

test('J7.2 改根之后：已记录的独立会话仍在原目录；之后新建的独立会话在新根下', async () => {
  const scratch = fakeScratch('/scratch-old')
  const j = await f043Journey({ scratch })
  try {
    const s1 = ok(await j.lifecycle.startRoom({ body: '@codex 一', mentions: [{ comboRef: CODEX.comboRef }], mode: 'implement', clientMessageId: 'c-1', idempotencyKey: 'room-1' }))
    assert.ok(s1.send.ok)
    await j.elapse()
    await j.answer(s1.send.dispatches[0]!.dispatch_id)
    const old = roomScratch('/scratch-old', s1.room.room_id)
    assert.equal(j.room(s1.room.room_id).scratch_path, old)

    scratch.setRoot('/scratch-new')
    const again = await j.answered(s1.room.room_id, 'm-2', [CLAUDE.comboRef])
    assert.equal(again.workspace_path, old)

    // 转成任务后同样沿用记录（随迁的是记录值，不是按新根重新派生）。
    const { task } = ok(await j.lifecycle.linkToNewTask({ roomId: s1.room.room_id, goal: '转', idempotencyKey: 'link-1' }))
    assert.equal(j.task(task.task_id).scratch_path, old)

    const s2 = ok(await j.lifecycle.startRoom({ body: '@codex 二', mentions: [{ comboRef: CODEX.comboRef }], mode: 'implement', clientMessageId: 'c-2', idempotencyKey: 'room-2' }))
    assert.ok(s2.send.ok)
    await j.elapse()
    assert.equal(j.reload(s2.send.dispatches[0]!.dispatch_id).workspace_path, roomScratch('/scratch-new', s2.room.room_id))
  } finally { await j.close() }
})

test('J7.3 scratchRoot 生效与缺省（真实落盘）：留空取 <profile 数据根>/orkest/scratch；配置后新任务用配置值、旧任务不动', async () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'f043-j7-')))
  const profileDir = join(base, 'profile')
  let configured: string | undefined
  const j = await f043Journey({ scratch: createScratchPort(() => scratchRootOf(configured, profileDir)) })
  try {
    const a = await j.newTask('缺省根')
    const da = await j.delivered(a.room.room_id, 'a-1')
    const defaultDir = taskScratch(join(profileDir, 'orkest', 'scratch'), a.task.task_id)
    assert.equal(da.state, 'submitted', `${da.failure_code ?? ''} ${da.failure_detail ?? ''}`)
    assert.equal(da.workspace_path, defaultDir, '缺省 = profile 数据根下的 orkest/scratch')
    assert.ok(statSync(defaultDir).isDirectory())

    configured = join(base, 'custom-root')
    const b = await j.newTask('配置根')
    const dbb = await j.delivered(b.room.room_id, 'b-1')
    assert.equal(dbb.workspace_path, taskScratch(configured, b.task.task_id), 'scratchRoot 生效')
    assert.ok(statSync(taskScratch(configured, b.task.task_id)).isDirectory())

    const again = await j.delivered(a.room.room_id, 'a-2', [CLAUDE.comboRef])
    assert.equal(again.workspace_path, defaultDir, '改配置后旧任务仍用记录值')
  } finally { await j.close(); rmSync(base, { recursive: true, force: true }) }
})
