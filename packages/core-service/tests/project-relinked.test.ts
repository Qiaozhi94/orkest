/**
 * BUG-20261202002 —— profile 换机后，记录的主目录路径经符号链接仍然存在（真实路径变了）：
 * 代码仓表写明真实路径（`relinked_to`）；有派工锁定时，改主目录**只**放行到这条真实路径；文件 tab 的说明写清现在指向哪、去哪改。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { Dispatch } from '@qiaozhi/orkest-core-domain'

import { ProjectFiles } from '../src/project-files.ts'
import { ProjectService } from '../src/project-service.ts'
import type { ProjectView } from '../src/project-service.ts'
import { SerialQueue } from '../src/queue.ts'
import type { Rejection } from '../src/dispatch-types.ts'
import { coreFixture } from './support/core.ts'
import type { CoreFixture } from './support/core.ts'

interface Ctx { readonly f: CoreFixture; readonly projects: ProjectService; readonly files: ProjectFiles; readonly root: string; readonly project: ProjectView; readonly recorded: string; readonly real: string; lock(): Promise<void> }

/** 在 `root/a` 建项目，再把它挪到 `root/a-real`、在原路径放一条指向它的链接——等于换到一台「原路径是链接」的机器上。 */
async function withRelinked(run: (c: Ctx) => Promise<void>): Promise<void> {
  const f = await coreFixture()
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'bug1202002-')))
  const queue = new SerialQueue()
  const projects = new ProjectService({ store: f.store, now: f.now, inDispatchQueue: task => queue.run(task) })
  const recorded = join(root, 'a')
  const real = join(root, 'a-real')
  mkdirSync(recorded)
  writeFileSync(join(recorded, 'README.md'), '# a\n')
  const made = await projects.createProject({ title: 'a', path: recorded, idempotencyKey: 'p-a' })
  if ('ok' in made) throw new Error(made.message)
  renameSync(recorded, real)
  symlinkSync(real, recorded)
  const lock = async (): Promise<void> => {
    await f.store.put('rooms', { room_id: 'rom_solo', project_id: made.project_id, title: 'solo', state: 'active', created_at: f.now() })
    await f.store.put('dispatches', {
      dispatch_id: 'dsp_sub', room_id: 'rom_solo', origin: 'user', target_participant_id: 'par_1', combo_snapshot: {}, instruction: 'i', context_sources: [], adoption: 'pending',
      state: 'settled', idempotency_key: 'idm_sub', created_at: f.now(), submitted_at: f.now(), workspace_path: recorded,
    } as Dispatch)
  }
  try { await run({ f, projects, files: new ProjectFiles({ store: f.store }), root, project: made, recorded, real, lock }) } finally { await f.close(); rmSync(root, { recursive: true, force: true }) }
}

const code = (v: unknown): string | undefined => ((v as Rejection).ok === false ? (v as Rejection).code : undefined)
const primaryOf = async (projects: ProjectService, projectId: string) => (await projects.listRepos({ projectId })).find(r => r.role === 'primary')

test('代码仓表：记录路径经链接仍在 → 状态可用，并写出真实路径；真实路径与记录相同时不写', () => withRelinked(async ({ projects, project, recorded, real }) => {
  const row = await primaryOf(projects, project.project_id)
  assert.equal(row?.resolved_path, recorded)
  assert.equal(row?.status, 'available')
  assert.equal(row?.relinked_to, real)
  assert.equal(code(await projects.setPrimaryRepo({ projectId: project.project_id, path: real })), undefined)
  assert.equal((await primaryOf(projects, project.project_id))?.relinked_to, undefined, '落到真实路径后不再提示')
}))

test('有派工锁定：改主目录只放行到记录路径的真实路径；改到别处照旧 project_workspace_locked', () => withRelinked(async ({ projects, project, root, recorded, real, lock }) => {
  await lock()
  const row = await primaryOf(projects, project.project_id)
  assert.equal(row?.primary_locked, true)
  const elsewhere = join(root, 'b')
  mkdirSync(elsewhere)
  assert.equal(code(await projects.inspectProjectDir({ entry: 'set_primary', projectId: project.project_id, path: elsewhere })), 'project_workspace_locked')
  assert.equal(code(await projects.setPrimaryRepo({ projectId: project.project_id, path: elsewhere })), 'project_workspace_locked')
  assert.equal(code(await projects.inspectProjectDir({ entry: 'set_primary', projectId: project.project_id, path: real })), undefined, '只读检查与写入口同一判定')
  const out = await projects.setPrimaryRepo({ projectId: project.project_id, path: real })
  assert.equal(code(out), undefined)
  assert.equal((out as { resolved_path: string }).resolved_path, real)
  assert.notEqual(recorded, real)
  assert.equal(code(await projects.setPrimaryRepo({ projectId: project.project_id, path: elsewhere })), 'project_workspace_locked', '落到真实路径之后仍是锁定的')
}))

test('有派工锁定、记录路径就是真实路径（没换过机器）：改到别处照旧被拒，不因本修复放宽；也不写 relinked_to', () => withRelinked(async ({ projects, project, recorded, real, lock }) => {
  rmSync(recorded)
  renameSync(real, recorded)
  await lock()
  assert.equal((await primaryOf(projects, project.project_id))?.relinked_to, undefined)
  const other = `${recorded}-other`
  mkdirSync(other)
  assert.equal(code(await projects.setPrimaryRepo({ projectId: project.project_id, path: other })), 'project_workspace_locked')
  assert.equal(code(await projects.inspectProjectDir({ entry: 'set_primary', projectId: project.project_id, path: other })), 'project_workspace_locked')
}))

test('记录路径的链接指向一个不同的目录：只放行到它现在的真实路径，那是用户能在设置里看到的同一条', () => withRelinked(async ({ projects, project, root, recorded, lock }) => {
  await lock()
  const moved = join(root, 'elsewhere')
  mkdirSync(moved)
  rmSync(recorded)
  symlinkSync(moved, recorded)
  assert.equal((await primaryOf(projects, project.project_id))?.relinked_to, moved, '表里写的就是能放行的那一条')
  assert.equal(code(await projects.setPrimaryRepo({ projectId: project.project_id, path: join(root, 'a-real') })), 'project_workspace_locked', '旧的真实路径不再是记录路径的真实路径')
}))

test('文件 tab：根经链接指向别处时仍拒读（root_unavailable），但说明写出现在指向哪、去设置改用真实路径', () => withRelinked(async ({ files, project, real }) => {
  const repoId = project.primary?.repo_id ?? ''
  const out = await files.listDir({ projectId: project.project_id, repoId, path: '' })
  assert.equal(code(out), 'root_unavailable')
  const message = (out as Rejection).message
  assert.match(message, new RegExp(real.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'), 'u'))
  assert.match(message, /设置/u)
}))
