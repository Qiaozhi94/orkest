/**
 * F012 T012（`FR-007`、`AC-006`；文档检视 F012-DOC-009）—— 派工预览与交付同一目录：只读解析，不写、不因目录不可用拒绝。
 * 文件来源按派工目录算：否则预览的缺项与交付不一致。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { TaskService } from '../src/logic.ts'
import type { ContextPreview } from '../src/logic.ts'
import { ProjectService } from '../src/project-service.ts'
import type { ProjectView } from '../src/project-service.ts'
import { CODEX, dispatchHarness } from './support/dispatch-harness.ts'
import type { ModeHarness } from './support/mode-harness.ts'

async function withProject(run: (c: { h: ModeHarness; main: string; project: ProjectView; projects: ProjectService }) => Promise<void>): Promise<void> {
  const h = await dispatchHarness()
  h.executors.setCapabilities('codex', { resume: true })
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'f012-preview-')))
  const main = join(root, 'main')
  mkdirSync(main)
  const projects = new ProjectService({ store: h.f.store, now: h.f.now, inDispatchQueue: h.dispatch.lifecycleHost.inQueue })
  const project = await projects.createProject({ path: main, idempotencyKey: 'p' }) as ProjectView
  await new TaskService(h.f).setProject({ taskId: h.task.task_id, projectId: project.project_id }, h.dispatch.lifecycleHost.inQueue)
  try { await run({ h, main, project, projects }) } finally { await h.f.close(); rmSync(root, { recursive: true, force: true }) }
}

const previewVerifyFile = async (h: ModeHarness, path: string) => await h.dispatch.previewContext({ roomId: h.room.room_id, target: { comboRef: CODEX.comboRef }, mode: 'verify', subjectPaths: [path] }) as ContextPreview

test('预览的文件来源按项目目录读，不写任何记录', () => withProject(async ({ h, main }) => {
  h.executors.workspaceFiles.set('docs/plan.md', '计划')
  const dispatchesBefore = h.f.store.list('dispatches').length
  const preview = await previewVerifyFile(h, 'docs/plan.md')
  assert.ok(preview.ok)
  assert.deepEqual(h.executors.workspaceFileReads.at(-1), { path: 'docs/plan.md', workspace: main })
  assert.equal(h.f.store.list('dispatches').length, dispatchesBefore)
  assert.equal(preview.workspaceIssue, undefined)
}))

test('F043：无项目新任务预览按将要创建的草稿目录读，标注待创建，没有提示', async () => {
  const h = await dispatchHarness()
  try {
    h.executors.workspaceFiles.set('a.md', 'x')
    const preview = await previewVerifyFile(h, 'a.md')
    assert.ok(preview.ok)
    const scratch = `/scratch/task-${h.task.task_id}`
    assert.deepEqual(h.executors.workspaceFileReads.at(-1), { path: 'a.md', workspace: scratch })
    assert.equal((preview as ContextPreview).workspaceIssue, undefined)
  } finally { await h.f.close() }
})

test('项目记录读不到：预览照给，带提示（发出去会失败），不抛错、不拒绝', () => withProject(async ({ h }) => {
  await h.f.store.put('tasks', { ...h.f.store.get('tasks', h.task.task_id)!, project_id: 'prj_gone' })
  const preview = await h.dispatch.previewContext({ roomId: h.room.room_id, target: { comboRef: CODEX.comboRef }, mode: 'implement' }) as ContextPreview
  assert.ok(preview.ok)
  assert.match(preview.workspaceIssue ?? '', /项目记录不可读/u)
}))

test('F053（AC-002）：项目独立会话的预览按项目主目录读（与交付同口径），不按草稿目录', () => withProject(async ({ h, main, project }) => {
  await h.f.store.put('rooms', { room_id: 'rom_solo', project_id: project.project_id, title: 'solo', state: 'active', created_at: h.f.now() })
  h.executors.workspaceFiles.set('docs/plan.md', '计划')
  const preview = await h.dispatch.previewContext({ roomId: 'rom_solo', target: { comboRef: CODEX.comboRef }, mode: 'verify', subjectPaths: ['docs/plan.md'] }) as ContextPreview
  assert.ok(preview.ok)
  assert.deepEqual(h.executors.workspaceFileReads.at(-1), { path: 'docs/plan.md', workspace: main })
  assert.equal(preview.workspaceIssue, undefined)
}))
