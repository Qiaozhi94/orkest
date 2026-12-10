/**
 * F053 T003 / T005（`FR-002`、`DR-002`、`IR-003`、`AC-002`；静默失效 #58）—— 作用域的项目。
 *
 * - `projectIdOfScope`：有有效任务取任务的项目（任务会话即使留有 `Room.project_id` 也不读），独立会话取会话自己的项目。
 * - 交付：项目会话首派在项目主目录、写 `workspace_path` 与参考仓、不建草稿目录；主目录不可用 `workspace_unavailable`，不退回草稿 / 全局。
 * - 视图：项目会话不给工作目录行（IR-003），无项目会话照旧。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { projectIdOfScope, scopeProjectFactsOf } from '@qiaozhi/orkest-core-domain'
import type { Room, Task } from '@qiaozhi/orkest-core-domain'

import { projectWorkspaceOf, scopeProjectIdOf } from '../src/delivery-workspace.ts'
import { ProjectService } from '../src/project-service.ts'
import type { ProjectView } from '../src/project-service.ts'
import { workspaceViewOf } from '../src/scratch-workspace.ts'
import { CODEX } from './support/dispatch-harness.ts'
import { lifecycleHarness, ok } from './support/lifecycle-harness.ts'
import type { LifecycleHarness } from './support/lifecycle-harness.ts'

const room = (over: Partial<Room>): Room => ({ room_id: 'r', title: 'r', state: 'active', created_at: 't', ...over })
const task = (over: Partial<Task>): Task => ({ task_id: 't1', goal: 'g', lifecycle: 'open', work_state: 'idle', pinned: false, starred: false, created_at: 't', updated_at: 't', ...over })

test('projectIdOfScope：任务会话取任务的项目、不读 Room.project_id；独立会话取会话的项目；都没有为 undefined', () => {
  const facts = scopeProjectFactsOf(
    [room({ room_id: 'in-task', task_id: 't1', project_id: 'prj_stale' }), room({ room_id: 'solo', project_id: 'prj_b' }), room({ room_id: 'plain' }), room({ room_id: 'no-proj-task', task_id: 't2', project_id: 'prj_stale' })],
    [task({ task_id: 't1', project_id: 'prj_a' }), task({ task_id: 't2' })],
  )
  assert.equal(projectIdOfScope({ room_id: 'in-task' }, facts), 'prj_a')
  assert.equal(projectIdOfScope({ room_id: 'no-proj-task' }, facts), undefined, '任务无项目时不回落到 Room.project_id')
  assert.equal(projectIdOfScope({ room_id: 'solo' }, facts), 'prj_b')
  assert.equal(projectIdOfScope({ room_id: 'plain' }, facts), undefined)
  assert.equal(projectIdOfScope({ room_id: 'missing' }, facts), undefined)
})

interface Ctx { readonly x: LifecycleHarness; readonly projects: ProjectService; readonly main: string; readonly p: ProjectView; dir(name: string): string }

async function withProject(run: (c: Ctx) => Promise<void>): Promise<void> {
  const x = await lifecycleHarness()
  x.h.executors.setCapabilities('codex', { stop: true, resume: true })
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'f053-scope-')))
  const dir = (name: string): string => { const p = join(root, name); mkdirSync(p, { recursive: true }); return p }
  const main = dir('main')
  const projects = new ProjectService({ store: x.h.f.store, now: x.h.f.now, inDispatchQueue: x.h.dispatch.lifecycleHost.inQueue })
  const made = await projects.createProject({ title: '甲', path: main, idempotencyKey: 'p' })
  if ('ok' in made) throw new Error(made.message)
  try { await run({ x, projects, main, p: made, dir }) } finally { await x.h.f.close(); rmSync(root, { recursive: true, force: true }) }
}

const startRoom = (x: LifecycleHarness, key: string, projectId?: string) => x.lifecycle.startRoom({
  body: '@codex 看看缓存层', mentions: [{ comboRef: CODEX.comboRef }], mode: 'implement', clientMessageId: `c-${key}`, idempotencyKey: key, ...(projectId === undefined ? {} : { projectId }),
})

test('项目会话首派：start 在主目录，写 workspace_path 与参考仓，不建草稿目录', () => withProject(async ({ x, projects, main, p, dir }) => {
  const ref = await projects.addRepo({ projectId: p.project_id, path: dir('ref') })
  assert.ok(!('ok' in ref))
  const r = ok(await startRoom(x, 'k-1', p.project_id))
  assert.ok(r.send.ok, JSON.stringify(r.send))
  await x.h.elapse()
  const d = x.h.f.store.get('dispatches', r.send.ok ? r.send.dispatches[0]!.dispatch_id : '')
  assert.equal(d?.state, 'submitted', `${d?.failure_code ?? ''} ${d?.failure_detail ?? ''}`)
  assert.equal(x.h.executors.calls.start.at(-1)?.workspace, main)
  assert.equal(d?.workspace_path, main)
  assert.deepEqual(d?.reference_repo_ids, [ref.repo_id])
  assert.equal(x.h.f.store.get('rooms', r.room.room_id)?.scratch_path, undefined, '项目会话不写草稿目录')
  assert.equal(scopeProjectIdOf(x.h.f.store, { room_id: r.room.room_id }), p.project_id)
}))

test('项目会话主目录不可用：以 workspace_unavailable 结算，不拉起进程、不退回草稿或全局目录', () => withProject(async ({ x, main, p }) => {
  rmSync(main, { recursive: true, force: true })
  const starts = x.h.executors.calls.start.length
  const r = ok(await startRoom(x, 'k-1', p.project_id))
  assert.ok(r.send.ok, JSON.stringify(r.send))
  await x.h.elapse()
  const d = x.h.f.store.get('dispatches', r.send.ok ? r.send.dispatches[0]!.dispatch_id : '')
  assert.equal(d?.failure_code, 'workspace_unavailable')
  assert.equal(x.h.executors.calls.start.length, starts)
  assert.equal(x.h.f.store.get('rooms', r.room.room_id)?.scratch_path, undefined)
}))

test('任务会话留有旧 Room.project_id：项目按任务（无项目即无），不按会话', () => withProject(async ({ x, p }) => {
  const stale = await x.addRoom('stale', { project_id: p.project_id })
  assert.equal(stale.task_id, x.h.task.task_id)
  assert.equal(scopeProjectIdOf(x.h.f.store, { room_id: 'stale' }), undefined)
  assert.equal(projectWorkspaceOf(x.h.f.store, { room_id: 'stale' }).kind, 'none')
}))

test('工作目录视图（IR-003）：项目会话不给；无项目会话照旧给', () => withProject(async ({ x, p }) => {
  const inProject = ok(await startRoom(x, 'k-1', p.project_id))
  const plain = ok(await startRoom(x, 'k-2'))
  const deps = { store: x.h.f.store, scratch: { root: () => ({ ok: true as const, path: '/scratch' }) }, fallbackWorkspace: '/repo' }
  assert.equal(workspaceViewOf(deps, { kind: 'room', id: inProject.room.room_id }), undefined)
  assert.ok(workspaceViewOf(deps, { kind: 'room', id: plain.room.room_id }) !== undefined)
}))
