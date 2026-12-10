/**
 * F053 T004（`FR-001`、`IR-001`、`DR-001`、`DR-003`、`AC-001`）—— `startRoom` 新建独立会话带项目。
 *
 * 带项目写进 `Room.project_id`；项目不存在 / 已归档、任务内会话带项目、类型不对、同键不同项目都零写入拒绝；不带项目与现状相同。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { ProjectService } from '../src/project-service.ts'
import type { ProjectView } from '../src/project-service.ts'
import { ROOM_PROJECT_IN_TASK } from '../src/room-lifecycle.ts'
import { CODEX } from './support/dispatch-harness.ts'
import { lifecycleHarness, ok, refused } from './support/lifecycle-harness.ts'
import type { LifecycleHarness } from './support/lifecycle-harness.ts'

interface Ctx { readonly x: LifecycleHarness; readonly projects: ProjectService; project(name: string): Promise<ProjectView> }

async function withCtx(run: (c: Ctx) => Promise<void>): Promise<void> {
  const x = await lifecycleHarness()
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'f053-start-room-')))
  const projects = new ProjectService({ store: x.h.f.store, now: x.h.f.now, inDispatchQueue: x.h.dispatch.lifecycleHost.inQueue })
  const project = async (name: string): Promise<ProjectView> => {
    const path = join(root, name)
    mkdirSync(path)
    const made = await projects.createProject({ title: name, path, idempotencyKey: `p-${name}` })
    if ('ok' in made) throw new Error(made.message)
    return made
  }
  try { await run({ x, projects, project }) } finally { await x.h.f.close(); rmSync(root, { recursive: true, force: true }) }
}

const counts = (x: LifecycleHarness) => ['rooms', 'participants', 'messages', 'dispatches', 'idempotency'].map(t => x.h.f.store.list(t as 'rooms').length)
const start = (x: LifecycleHarness, over: Record<string, unknown> = {}) => x.lifecycle.startRoom({
  body: '看看这个仓库的缓存层', mentions: [{ comboRef: CODEX.comboRef }], mode: 'discuss', clientMessageId: 'c-1', idempotencyKey: 'k-1', ...over,
} as never)

test('带项目：会话记录 project_id，首条消息照常派工', () => withCtx(async ({ x, project }) => {
  const p = await project('a')
  const r = ok(await start(x, { projectId: p.project_id }))
  assert.equal(r.room.task_id, undefined)
  assert.equal(r.room.project_id, p.project_id)
  assert.equal(x.h.f.store.get('rooms', r.room.room_id)?.project_id, p.project_id)
  assert.ok(r.send.ok, JSON.stringify(r.send))
}))

test('不带项目：与现状相同（不写 project_id）', () => withCtx(async ({ x }) => {
  const r = ok(await start(x))
  assert.equal(r.room.project_id, undefined)
}))

test('项目不存在 / 已归档：零写入拒绝', () => withCtx(async ({ x, projects, project }) => {
  const p = await project('a')
  await projects.setProjectArchived({ projectId: p.project_id, archived: true })
  const before = counts(x) // 建项目本身写一条幂等记录，基线取在它之后
  assert.equal(refused(await start(x, { projectId: 'prj_none' })).code, 'project_not_found')
  assert.equal(refused(await start(x, { projectId: p.project_id, idempotencyKey: 'k-2' })).code, 'project_archived')
  assert.deepEqual(counts(x), before, '会话、参与者、消息、派工、幂等记录都不写')
}))

test('任务内新会话带项目 / projectId 类型不对：invalid_input，零写入', () => withCtx(async ({ x, project }) => {
  const p = await project('a')
  const before = counts(x)
  const inTask = refused(await start(x, { taskId: x.h.task.task_id, projectId: p.project_id }))
  assert.deepEqual([inTask.code, inTask.message], ['invalid_input', ROOM_PROJECT_IN_TASK])
  assert.equal(refused(await start(x, { projectId: 42 })).code, 'invalid_input')
  assert.deepEqual(counts(x), before)
}))

test('幂等（DR-003）：同键同项目重放返回同一会话；同键不同项目 / 去掉项目都判冲突', () => withCtx(async ({ x, project }) => {
  const a = await project('a')
  const b = await project('b')
  const first = ok(await start(x, { projectId: a.project_id }))
  const before = counts(x)
  assert.equal(ok(await start(x, { projectId: a.project_id })).room.room_id, first.room.room_id)
  assert.deepEqual(counts(x), before)
  assert.equal(refused(await start(x, { projectId: b.project_id })).code, 'idempotency_conflict')
  assert.equal(refused(await start(x)).code, 'idempotency_conflict')
}))

test('幂等：原请求不带项目，重放时带项目也判冲突', () => withCtx(async ({ x, project }) => {
  const a = await project('a')
  ok(await start(x))
  assert.equal(refused(await start(x, { projectId: a.project_id })).code, 'idempotency_conflict')
}))

test('F053-CODE-003（DR-004）：会话同时留有项目与草稿目录（非正常数据）时，转成任务只带项目、不随迁 scratch_path', () => withCtx(async ({ x, project }) => {
  const p = await project('a')
  await x.addRoom('rom_both', { project_id: p.project_id, scratch_path: '/scratch/room-rom_both' }, true)
  const linked = ok(await x.lifecycle.linkToNewTask({ roomId: 'rom_both', goal: '转成任务', idempotencyKey: 'link-both' }))
  const task = x.h.f.store.get('tasks', linked.task.task_id)
  assert.equal(task?.project_id, p.project_id)
  assert.equal(task?.scratch_path, undefined, '项目优先，不带草稿目录')
}))

test('F053-CODE-003：无项目会话转成任务照旧随迁 scratch_path（F043 FR-002）', () => withCtx(async ({ x }) => {
  await x.addRoom('rom_scratch', { scratch_path: '/scratch/room-rom_scratch' }, true)
  const linked = ok(await x.lifecycle.linkToNewTask({ roomId: 'rom_scratch', goal: '转成任务', idempotencyKey: 'link-scratch' }))
  const task = x.h.f.store.get('tasks', linked.task.task_id)
  assert.deepEqual([task?.project_id, task?.scratch_path], [undefined, '/scratch/room-rom_scratch'])
}))
