/**
 * F012 T006（`FR-004`、`IR-002`、`DR-006`、`DR-008`、`AC-002`）—— 新建任务带项目：新建页发送走 `startTask`、「仅创建」走 `createTask`，两条都要带上。
 *
 * 文档检视 F012-DOC-001 / 027：只改一条，选了项目也会静默建成无项目任务，成员在启动目录干活。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { taskCreationIdsOf } from '@qiaozhi/orkest-core-domain'

import { DispatchService, startTask, TaskService } from '../src/logic.ts'
import { ProjectService } from '../src/project-service.ts'
import type { ProjectView } from '../src/project-service.ts'
import type { Rejection } from '../src/dispatch-types.ts'
import { CODEX, dispatchHarness } from './support/dispatch-harness.ts'

type H = Awaited<ReturnType<typeof dispatchHarness>>
interface Ctx { readonly h: H; readonly tasks: TaskService; readonly dispatch: DispatchService; readonly projects: ProjectService; project(name: string): Promise<ProjectView> }

async function withCtx(run: (c: Ctx) => Promise<void>): Promise<void> {
  const h = await dispatchHarness()
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'f012-start-')))
  const projects = new ProjectService({ store: h.f.store, now: h.f.now, inDispatchQueue: h.dispatch.lifecycleHost.inQueue })
  const project = async (name: string): Promise<ProjectView> => {
    const path = join(root, name)
    mkdirSync(path)
    const made = await projects.createProject({ title: name, path, idempotencyKey: `p-${name}` })
    if ('ok' in made) throw new Error(made.message)
    return made
  }
  try { await run({ h, tasks: new TaskService(h.f), dispatch: h.dispatch, projects, project }) } finally { await h.f.close(); rmSync(root, { recursive: true, force: true }) }
}

const input = { goal: '做点事', comboRef: CODEX.comboRef, idempotencyKey: 'new-1' }

test('startTask 带项目：任务带上项目；Room 不再写 project_id（只读有效任务，DR-006）', () => withCtx(async ({ h, tasks, dispatch, project }) => {
  const p = await project('a')
  const out = await startTask({ tasks, dispatch }, { ...input, projectId: p.project_id })
  assert.ok(out.ok, JSON.stringify(out))
  if (!out.ok) return
  assert.equal(out.task.project_id, p.project_id)
  assert.equal(out.room.project_id, undefined)
  assert.equal(h.f.store.get('rooms', out.room.room_id)?.project_id, undefined)
}))

test('startTask 不带项目：与现状相同', () => withCtx(async ({ tasks, dispatch }) => {
  const out = await startTask({ tasks, dispatch }, input)
  assert.ok(out.ok)
  if (out.ok) assert.equal(out.task.project_id, undefined)
}))

test('startTask 项目校验在零写入的预检里：不存在、已归档都拒，什么都不写；类型不对也拒', () => withCtx(async ({ h, tasks, dispatch, projects, project }) => {
  const before = { tasks: h.f.store.list('tasks').length, dispatches: h.f.store.list('dispatches').length } // 支架预建了一个任务
  const missing = await startTask({ tasks, dispatch }, { ...input, projectId: 'prj_none' })
  assert.deepEqual([missing.ok, !missing.ok && missing.code], [false, 'project_not_found'])
  const p = await project('a')
  await projects.setProjectArchived({ projectId: p.project_id, archived: true })
  const archived = await startTask({ tasks, dispatch }, { ...input, idempotencyKey: 'new-2', projectId: p.project_id })
  assert.deepEqual([archived.ok, !archived.ok && archived.code], [false, 'project_archived'])
  const bad = await startTask({ tasks, dispatch }, { ...input, idempotencyKey: 'new-3', projectId: 42 as never })
  assert.deepEqual([bad.ok, !bad.ok && bad.code], [false, 'invalid_input'])
  assert.deepEqual({ tasks: h.f.store.list('tasks').length, dispatches: h.f.store.list('dispatches').length }, before)
}))

test('「仅创建」的入口 createChecked：带项目；项目不对返回拒绝，不抛错、不写', () => withCtx(async ({ h, tasks, project }) => {
  const p = await project('a')
  const before = h.f.store.list('tasks').length
  const made = await tasks.createChecked({ goal: 'g', idempotencyKey: 'c-1', projectId: p.project_id })
  assert.ok(!('ok' in made))
  if (!('ok' in made)) assert.equal(made.task.project_id, p.project_id)
  const none = await tasks.createChecked({ goal: 'g', idempotencyKey: 'c-2', projectId: 'prj_none' }) as Rejection
  assert.equal(none.code, 'project_not_found')
  assert.equal(h.f.store.list('tasks').length, before + 1)
}))

test('幂等比创建时的值：同键不同项目报冲突；改项目之后原请求重试不误判；项目归档后原请求重试仍拿到任务', () => withCtx(async ({ h, tasks, dispatch, projects, project }) => {
  const a = await project('a')
  const b = await project('b')
  const created = await tasks.createChecked({ goal: 'g', idempotencyKey: 'c-1', projectId: a.project_id })
  assert.ok(!('ok' in created))
  const conflict = await tasks.createChecked({ goal: 'g', idempotencyKey: 'c-1', projectId: b.project_id }) as Rejection
  assert.equal(conflict.code, 'idempotency_conflict')
  const none = await tasks.createChecked({ goal: 'g', idempotencyKey: 'c-1' }) as Rejection
  assert.equal(none.code, 'idempotency_conflict', '不带项目也算不同请求')
  const taskId = taskCreationIdsOf('c-1').task_id
  const moved = await tasks.setProject({ taskId, projectId: b.project_id }, h.dispatch.lifecycleHost.inQueue)
  assert.ok(!('ok' in moved) || moved.ok !== false, JSON.stringify(moved))
  const retried = await tasks.createChecked({ goal: 'g', idempotencyKey: 'c-1', projectId: a.project_id })
  assert.ok(!('ok' in retried), JSON.stringify(retried))
  if (!('ok' in retried)) assert.equal(retried.task.project_id, b.project_id, '重试拿到现状，不被改回去')
  // startTask 重试同理：项目后来归档了，已建好的请求照样补齐。
  const first = await startTask({ tasks, dispatch }, { ...input, projectId: a.project_id })
  assert.ok(first.ok)
  await projects.setProjectArchived({ projectId: a.project_id, archived: true })
  const again = await startTask({ tasks, dispatch }, { ...input, projectId: a.project_id })
  assert.ok(again.ok, JSON.stringify(again))
}))

test('旧幂等记录（没有 project_id）：不带项目的重试照常', () => withCtx(async ({ h, tasks }) => {
  await tasks.createTask({ goal: 'g', idempotencyKey: 'old' })
  const ids = taskCreationIdsOf('old')
  const row = h.f.store.get('idempotency', ids.idempotency_key)
  assert.equal(row?.project_id, undefined)
  assert.equal((await tasks.createTask({ goal: 'g', idempotencyKey: 'old' })).task.task_id, ids.task_id)
}))
