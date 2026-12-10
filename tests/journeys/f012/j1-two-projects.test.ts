/**
 * F012 T101 [TEST] · 旅程 J1 两个项目（`US-001`、`SC-001`、`AC-003`、`AC-006`）。
 *
 * 同一实例里两个不同仓库的项目同时派工：进程目录、派工记录、变更清单、交付件都各归各的，不串到全局目录，也不误报重叠；重启之后依然可读。
 * 无项目任务照旧在全局目录、不写字段（`AC-012`）。
 *
 * 执行：`npm run build:core-service && node --test tests/journeys/f012/j1-two-projects.test.ts`
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

import type { DeclaredResult, WorkspaceChangeSet } from '@qiaozhi/orkest-contracts'

import { CLAUDE, createHarness, handoffOf, projectWithTask, put, repoIn, waitFor } from './harness.ts'
import type { Harness } from './harness.ts'

interface WorkspaceReads {
  listChangeSets(i: { taskId: string }): Promise<readonly WorkspaceChangeSet[]>
  diff(i: { executionId: string; path: string }): Promise<{ readonly ok?: boolean; readonly code?: string; readonly text?: string }>
}
const changeSetOf = async (h: Harness, taskId: string, executionId: string): Promise<WorkspaceChangeSet> => {
  const reads = h.service<WorkspaceReads>('orkestWorkspaceRemote')
  assert.ok(reads)
  const set = (await reads.listChangeSets({ taskId })).find(s => s.execution_id === executionId)
  assert.ok(set, `执行 ${executionId} 有一组变更`)
  return set
}
const readOf = async (h: Harness, executionId: string, path: string): Promise<string> => {
  const ws = h.service<{ readFile(e: string, p: string): Promise<{ ok: true; bytes: Uint8Array } | { ok: false; code: string }> }>('orkestWorkspace')
  assert.ok(ws)
  const out = await ws.readFile(executionId, path)
  assert.ok(out.ok, JSON.stringify(out))
  return Buffer.from(out.bytes).toString('utf8')
}

test('J1.1 两个项目同时派工：目录、变更清单、交付件各归各的，重启后依然可读（SC-001）', async () => {
  const h = await createHarness({ files: { 'global.txt': '全局目录\n' } })
  try {
    const repoA = repoIn(h, 'a', { 'a.txt': 'a1\n', 'same.md': '甲原文\n' })
    const repoB = repoIn(h, 'b', { 'b.txt': 'b1\n', 'same.md': '乙原文\n' })
    const a = await projectWithTask(h, '项目甲', repoA)
    const b = await projectWithTask(h, '项目乙', repoB)
    const [sa, sb] = await Promise.all([h.send(a.roomId, '@codex 改甲'), h.send(b.roomId, '@codex 改乙')])

    // 进程目录与派工记录（AC-003）。
    assert.equal(h.openWorkspaceOf(sa.exec.execution_id), repoA)
    assert.equal(h.openWorkspaceOf(sb.exec.execution_id), repoB)
    assert.equal(h.store.get('dispatches', sa.dispatch.dispatch_id)?.workspace_path, repoA)
    assert.equal(h.store.get('dispatches', sb.dispatch.dispatch_id)?.workspace_path, repoB)
    assert.equal(h.snapshotRow(sa.exec.execution_id)?.state, 'before_ok')
    assert.equal(h.snapshotRow(sb.exec.execution_id)?.state, 'before_ok')

    // 两边都在跑：各改各的，同名文件内容不同。
    put(repoA, 'a.txt', 'a2\n')
    put(repoA, 'same.md', '甲改过\n')
    put(repoB, 'same.md', '乙改过\n')
    put(repoB, 'only-b.txt', 'b\n')
    await h.handoff(sa.exec, handoffOf('same.md', CLAUDE))
    await h.handoff(sb.exec, handoffOf('same.md', CLAUDE))
    await Promise.all([h.finishTurn(a.roomId, sa.exec), h.finishTurn(b.roomId, sb.exec)])
    await Promise.all([h.settled(sa.exec.execution_id, 'ok', true), h.settled(sb.exec.execution_id, 'ok', true)])

    const check = async (): Promise<void> => {
      const setA = await changeSetOf(h, a.taskId, sa.exec.execution_id)
      const setB = await changeSetOf(h, b.taskId, sb.exec.execution_id)
      assert.deepEqual(setA.files.map(f => f.path).sort(), ['a.txt', 'same.md'], '甲的清单只有甲的改动')
      assert.deepEqual(setB.files.map(f => f.path).sort(), ['only-b.txt', 'same.md'], '乙的清单只有乙的改动')
      assert.deepEqual(setA.overlaps, [], '不同项目时间窗重叠也不算重叠（AC-006）')
      assert.deepEqual(setB.overlaps, [])
      const declared = (set: WorkspaceChangeSet): readonly DeclaredResult[] => set.declared_results ?? []
      assert.deepEqual(declared(setA).map(r => [r.path, r.rejected]), [['same.md', undefined]])
      assert.deepEqual(declared(setB).map(r => [r.path, r.rejected]), [['same.md', undefined]])
      assert.notEqual(declared(setA)[0]?.blob, declared(setB)[0]?.blob, '同名交付件内容各是各的')
      assert.equal(await readOf(h, sa.exec.execution_id, 'same.md'), '甲改过\n')
      assert.equal(await readOf(h, sb.exec.execution_id, 'same.md'), '乙改过\n')
    }
    await check()

    // 全局目录没有被碰过。
    assert.equal(readFileSync(join(h.repo, 'global.txt'), 'utf8'), '全局目录\n')

    await h.restart()
    await waitFor(async () => (await h.view(a.roomId)).dispatches.some(d => d.dispatch_id === sa.dispatch.dispatch_id), '重启后读得到派工')
    await check()
    assert.equal(h.store.get('dispatches', sa.dispatch.dispatch_id)?.workspace_path, repoA, '重启后记录不变')
  } finally { await h.close() }
})

test('J1.2 同一实例里无项目任务（F043 起）：进程在它的草稿目录，不在全局目录、也不在项目目录；不写参考仓', async () => {
  const h = await createHarness({ files: { 'global.txt': 'x\n' } })
  try {
    const repoA = repoIn(h, 'a', { 'a.txt': 'a\n' })
    await projectWithTask(h, '项目甲', repoA)
    const { task, room } = await h.task('没有项目的任务', { project: false })
    const { dispatch, exec } = await h.send(room.room_id, '@codex 干活')
    const scratch = h.store.get('tasks', task.task_id)?.scratch_path
    assert.ok(scratch !== undefined, '任务记下了草稿目录')
    assert.equal(h.openWorkspaceOf(exec.execution_id), scratch)
    assert.notEqual(scratch, h.repo)
    const stored = h.store.get('dispatches', dispatch.dispatch_id)
    assert.equal(stored?.workspace_path, scratch)
    assert.equal(stored?.reference_repo_ids, undefined)
  } finally { await h.close() }
})
