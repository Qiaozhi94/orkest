/**
 * F043 T907 [TEST] · 旅程 J6 派工预览（`AC-006`；`FR-005`）。
 *
 * 预览按 FR-001 只读解析工作目录：
 * - 新工作尚未创建 → 显示将要创建的路径并标注「首次派工时创建」（`workspacePending`），预览本身不建目录、不写记录；
 * - 已记录 → 显示记录路径（不再标待创建）；
 * - 草稿根不可用 → 给出原因（`workspaceIssue`），预览本身不报错。
 * 预览显示的路径与随后交付写下的 `workspace_path` 同值（真实落盘端口与内存端口各一遍）。
 *
 * 执行：`node --test tests/journeys/f043/j6-preview.test.ts`
 */
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import type { ContextPreview } from '@qiaozhi/orkest-core-service/logic'

import { createScratchPort } from '../../../packages/core-service/src/scratch-port.ts'
import { fakeScratch } from '../../../packages/core-service/tests/support/fake-scratch.ts'
import { CLAUDE, CODEX, f043Journey, ok, roomScratch, taskScratch } from './harness.ts'
import type { F043Journey } from './harness.ts'

const preview = async (j: F043Journey, roomId: string, comboRef = CODEX.comboRef): Promise<ContextPreview> =>
  ok(await j.dispatch.previewContext({ roomId, target: { comboRef }, mode: 'implement' }))

test('J6.1 待创建 → 交付：预览给将要创建的路径并标待创建，不建目录不写记录；交付写下同一路径；之后预览显示已记录', async () => {
  const scratch = fakeScratch()
  const j = await f043Journey({ scratch })
  try {
    const { task, room } = await j.newTask('预览')
    const expected = taskScratch('/scratch', task.task_id)
    const before = await preview(j, room.room_id)
    assert.equal(before.workspacePath, expected, '显示将要创建的路径')
    assert.equal(before.workspacePending, true, '标注首次派工时创建')
    assert.equal(before.workspaceIssue, undefined)
    assert.deepEqual(scratch.prepared, [], '预览只读：不准备目录')
    assert.equal(j.task(task.task_id).scratch_path, undefined, '预览不写记录')

    const d = await j.delivered(room.room_id, 'm-1')
    assert.equal(d.workspace_path, before.workspacePath, '预览路径 = 交付写下的 workspace_path')

    const after = await preview(j, room.room_id, CLAUDE.comboRef)
    assert.equal(after.workspacePath, expected, '已记录：显示记录路径')
    assert.equal(after.workspacePending, undefined, '已建，不再标待创建')
    const second = await j.delivered(room.room_id, 'm-2', [CLAUDE.comboRef])
    assert.equal(second.workspace_path, after.workspacePath)
  } finally { await j.close() }
})

test('J6.2 真实落盘：预览路径与交付后的真实路径同值；预览不在磁盘上建目录', async () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'f043-j6-')))
  const root = join(base, 'scratch')
  const j = await f043Journey({ scratch: createScratchPort(() => ({ ok: true, path: root })) })
  try {
    const { task, room } = await j.newTask('真实目录')
    const p = await preview(j, room.room_id)
    assert.equal(p.workspacePath, taskScratch(root, task.task_id))
    assert.equal(p.workspacePending, true)
    assert.equal(existsSync(root), false, '预览不建草稿根')
    const d = await j.delivered(room.room_id, 'm-1')
    assert.equal(d.state, 'submitted', `${d.failure_code ?? ''} ${d.failure_detail ?? ''}`)
    assert.equal(d.workspace_path, p.workspacePath)
  } finally { await j.close(); rmSync(base, { recursive: true, force: true }) }
})

test('J6.3 草稿根不可用：预览照常返回并给出原因；随后交付以 scratch_unavailable 失败（与预览一致）', async () => {
  const scratch = fakeScratch()
  scratch.setRoot(undefined) // 注意：fakeScratch(undefined) 会落到缺省参数 '/scratch'，必须经 setRoot
  const j = await f043Journey({ scratch })
  try {
    const { task, room } = await j.newTask('没有根')
    const p = await preview(j, room.room_id)
    assert.equal(p.ok, true, '预览本身不报错')
    assert.ok(typeof p.workspaceIssue === 'string' && p.workspaceIssue.trim() !== '', `给出原因：${JSON.stringify(p.workspaceIssue)}`)
    assert.notEqual(p.workspacePath, j.fallbackWorkspace, '不把全局目录当成将要使用的目录')
    const d = await j.delivered(room.room_id, 'm-1')
    assert.deepEqual([d.state, d.failure_code], ['failed', 'scratch_unavailable'])
    assert.equal(j.task(task.task_id).scratch_path, undefined)
  } finally { await j.close() }
})

test('J6.4 独立会话：已记录后预览显示会话的草稿目录，与交付同值', async () => {
  const j = await f043Journey()
  try {
    const started = ok(await j.lifecycle.startRoom({ body: '@codex 写', mentions: [{ comboRef: CODEX.comboRef }], mode: 'implement', clientMessageId: 'c-1', idempotencyKey: 'room-1' }))
    assert.ok(started.send.ok)
    await j.elapse()
    const expected = roomScratch('/scratch', started.room.room_id)
    assert.equal(j.reload(started.send.dispatches[0]!.dispatch_id).workspace_path, expected)
    const p = await preview(j, started.room.room_id, CLAUDE.comboRef)
    assert.equal(p.workspacePath, expected)
    assert.equal(p.workspacePending, undefined)
    const d = await j.delivered(started.room.room_id, 'm-2', [CLAUDE.comboRef])
    assert.equal(d.workspace_path, p.workspacePath)
  } finally { await j.close() }
})

test('J6.5 记录已在而草稿根随后变得不可用：预览按记录显示路径、不报不可用（记录优先于派生，FR-001 第 2 步）', async () => {
  const scratch = fakeScratch()
  const j = await f043Journey({ scratch })
  try {
    const { task, room } = await j.newTask('根后来没了')
    await j.answered(room.room_id, 'm-1')
    scratch.setRoot(undefined)
    const p = await preview(j, room.room_id, CLAUDE.comboRef)
    assert.equal(p.workspacePath, taskScratch('/scratch', task.task_id))
    assert.equal(p.workspaceIssue, undefined)
    const d = await j.delivered(room.room_id, 'm-2', [CLAUDE.comboRef])
    assert.equal(d.state, 'submitted', `${d.failure_code ?? ''} ${d.failure_detail ?? ''}`)
    assert.equal(d.workspace_path, p.workspacePath)
  } finally { await j.close() }
})
