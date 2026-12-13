/**
 * F012 T005（`FR-001` / `FR-002` / `FR-003`、`IR-001` / `IR-006`、`AC-001`）—— 项目与代码仓的唯一写者。
 *
 * 路径校验走真实文件系统：存真实路径（符号链接归一）、不存在 / 不是目录当场拒。主目录的锁定从派工事实派生，
 * 原目录确实不存在才解锁（用户 2026-11-05，文档检视 F012-DOC-013）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'

import type { Dispatch, Task } from '@qiaozhi/orkest-core-domain'

import { directoryGone } from '../src/project-paths.ts'
import { ProjectService } from '../src/project-service.ts'
import type { ProjectRepoView, ProjectView } from '../src/project-service.ts'
import { SerialQueue } from '../src/queue.ts'
import type { Rejection } from '../src/dispatch-types.ts'
import { coreFixture } from './support/core.ts'
import type { CoreFixture } from './support/core.ts'

interface Ctx { readonly f: CoreFixture; readonly projects: ProjectService; readonly root: string; dir(name: string): string }

async function withCtx(run: (c: Ctx) => Promise<void>): Promise<void> {
  const f = await coreFixture()
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'f012-project-')))
  const queue = new SerialQueue()
  const projects = new ProjectService({ store: f.store, now: f.now, inDispatchQueue: task => queue.run(task) })
  const dir = (name: string): string => { const p = join(root, name); mkdirSync(p, { recursive: true }); return p }
  try { await run({ f, projects, root, dir }) } finally { await f.close(); rmSync(root, { recursive: true, force: true }) }
}

const isRejection = (v: unknown): v is Rejection => typeof v === 'object' && v !== null && (v as { ok?: unknown }).ok === false
function ok<T>(v: T | Rejection): T {
  if (isRejection(v)) throw new Error(`被拒：${v.code} ${v.message}`)
  return v
}
const code = (v: unknown): string | undefined => (isRejection(v) ? v.code : undefined)
const AT = '2026-09-23T09:00:00.000Z'

async function seedDispatch(f: CoreFixture, projectId: string, over: Partial<Dispatch> = {}): Promise<void> {
  const task = { task_id: 'tsk_1', goal: 'g', lifecycle: 'open', work_state: 'idle', pinned: false, starred: false, created_at: AT, updated_at: AT, project_id: projectId } as Task
  await f.store.put('tasks', task)
  await f.store.put('rooms', { room_id: 'rom_1', task_id: 'tsk_1', title: 'r', state: 'active', created_at: AT })
  await f.store.put('dispatches', {
    dispatch_id: 'dsp_1', room_id: 'rom_1', task_id: 'tsk_1', origin: 'user', target_participant_id: 'par_1', combo_snapshot: {},
    instruction: 'i', context_sources: [], adoption: 'pending', state: 'settled', idempotency_key: 'idm_1', created_at: AT, submitted_at: AT, ...over,
  } as Dispatch)
}

test('新建项目：存真实路径，名称缺省取目录名，主目录就绪', () => withCtx(async ({ projects, dir, root }) => {
  const real = dir('orkest')
  const link = join(root, 'link-to-orkest')
  symlinkSync(real, link)
  const made: ProjectView = ok(await projects.createProject({ path: link, idempotencyKey: 'k1' }))
  assert.equal(made.title, 'link-to-orkest', '名称取用户给的路径的目录名')
  assert.equal(made.primary?.resolved_path, real, '存真实路径')
  assert.equal(made.state, 'active')
  assert.deepEqual((await projects.listProjects({})).map(p => p.project_id), [made.project_id])
}))

test('新建项目的路径校验：不存在、不是目录、相对路径当场拒，什么都不写', () => withCtx(async ({ f, projects, root }) => {
  writeFileSync(join(root, 'file.txt'), 'x')
  assert.equal(code(await projects.createProject({ path: join(root, 'nope'), idempotencyKey: 'k1' })), 'path_not_found')
  assert.equal(code(await projects.createProject({ path: join(root, 'file.txt'), idempotencyKey: 'k2' })), 'path_not_directory')
  assert.equal(code(await projects.createProject({ path: 'relative/path', idempotencyKey: 'k3' })), 'invalid_input')
  assert.equal(code(await projects.createProject({ path: '', idempotencyKey: 'k4' })), 'invalid_input')
  assert.equal(code(await projects.createProject({ path: root, idempotencyKey: '' })), 'invalid_input')
  assert.deepEqual(f.store.list('projects'), [])
  assert.deepEqual(f.store.list('repo_refs'), [])
}))

test('主目录在未归档项目之间不重复：符号链接也算同一个；指明被谁占用', () => withCtx(async ({ projects, dir, root }) => {
  const real = dir('a')
  ok(await projects.createProject({ title: '项目甲', path: real, idempotencyKey: 'k1' }))
  const link = join(root, 'alias')
  symlinkSync(real, link)
  const second = await projects.createProject({ path: link, idempotencyKey: 'k2' })
  assert.equal(code(second), 'primary_in_use')
  assert.match((second as Rejection).message, /项目甲/u)
}))

test('幂等：同键同参返回同一项目；同键异参报冲突；之后改过名与主目录，原请求重试仍不误判', () => withCtx(async ({ f, projects, dir }) => {
  const a = dir('a')
  const first = ok(await projects.createProject({ title: 'A', path: a, idempotencyKey: 'k1' }))
  assert.equal(ok(await projects.createProject({ title: 'A', path: a, idempotencyKey: 'k1' })).project_id, first.project_id)
  assert.equal(f.store.list('projects').length, 1)
  assert.equal(code(await projects.createProject({ title: 'B', path: a, idempotencyKey: 'k1' })), 'idempotency_conflict')
  assert.equal(code(await projects.createProject({ title: 'A', path: dir('b'), idempotencyKey: 'k1' })), 'idempotency_conflict')
  ok(await projects.updateProject({ projectId: first.project_id, title: '改过的名字' }))
  const retried = ok(await projects.createProject({ title: 'A', path: a, idempotencyKey: 'k1' }))
  assert.equal(retried.title, '改过的名字', '重试拿到现状，不被改回去')
}))

test('并发新建：同一目录只有一个成功（项目写入串行）', () => withCtx(async ({ f, projects, dir }) => {
  const a = dir('a')
  const results = await Promise.all([projects.createProject({ path: a, idempotencyKey: 'k1' }), projects.createProject({ path: a, idempotencyKey: 'k2' })])
  assert.deepEqual(results.map(code).sort(), ['primary_in_use', undefined].sort())
  assert.equal(f.store.list('projects').length, 1)
}))

test('编辑项目：只改给的字段；空名称拒；空说明清除；项目不存在', () => withCtx(async ({ projects, dir }) => {
  const p = ok(await projects.createProject({ title: 'A', description: '说明', path: dir('a'), idempotencyKey: 'k1' }))
  assert.equal(ok(await projects.updateProject({ projectId: p.project_id, title: 'B' })).description, '说明')
  assert.equal(code(await projects.updateProject({ projectId: p.project_id, title: '  ' })), 'invalid_input')
  assert.equal(ok(await projects.updateProject({ projectId: p.project_id, description: '' })).description, undefined)
  assert.equal(code(await projects.updateProject({ projectId: 'prj_none', title: 'B' })), 'project_not_found')
}))

test('归档与恢复：归档后默认不列；主目录可被别的项目使用；此时恢复报占用', () => withCtx(async ({ projects, dir }) => {
  const a = dir('a')
  const p = ok(await projects.createProject({ title: '甲', path: a, idempotencyKey: 'k1' }))
  assert.equal(ok(await projects.setProjectArchived({ projectId: p.project_id, archived: true })).state, 'archived')
  assert.deepEqual(await projects.listProjects({}), [])
  assert.equal((await projects.listProjects({ includeArchived: true })).length, 1)
  ok(await projects.createProject({ title: '乙', path: a, idempotencyKey: 'k2' }))
  const back = await projects.setProjectArchived({ projectId: p.project_id, archived: false })
  assert.equal(code(back), 'primary_in_use')
  assert.match((back as Rejection).message, /乙/u)
  assert.equal(code(await projects.setProjectArchived({ projectId: 'prj_none', archived: true })), 'project_not_found')
}))

test('参考仓：可有多个；不得重复、不得等于主目录；路径规则同主目录', () => withCtx(async ({ projects, dir, root }) => {
  const a = dir('a')
  const p = ok(await projects.createProject({ path: a, idempotencyKey: 'k1' }))
  const r1 = ok(await projects.addRepo({ projectId: p.project_id, path: dir('ref1') }))
  ok(await projects.addRepo({ projectId: p.project_id, path: dir('ref2') }))
  assert.equal(r1.role, 'reference')
  assert.equal(r1.display_name, 'ref1')
  assert.equal(code(await projects.addRepo({ projectId: p.project_id, path: dir('ref1') })), 'repo_duplicate')
  assert.equal(code(await projects.addRepo({ projectId: p.project_id, path: a })), 'repo_is_primary')
  assert.equal(code(await projects.addRepo({ projectId: p.project_id, path: join(root, 'nope') })), 'path_not_found')
  assert.equal(code(await projects.addRepo({ projectId: 'prj_none', path: a })), 'project_not_found')
  assert.equal((await projects.listRepos({ projectId: p.project_id })).length, 3)
}))

test('移除参考仓是软删：列表、去重都不再算它，记录留给历史派工；再加回来同一 id；主目录不能移除', () => withCtx(async ({ f, projects, dir }) => {
  const p = ok(await projects.createProject({ path: dir('a'), idempotencyKey: 'k1' }))
  const ref = ok(await projects.addRepo({ projectId: p.project_id, path: dir('ref') }))
  const removed = ok(await projects.removeRepo({ projectId: p.project_id, repoId: ref.repo_id }))
  assert.ok(removed.removed_at !== undefined)
  assert.equal((await projects.listRepos({ projectId: p.project_id })).some(r => r.repo_id === ref.repo_id), false)
  assert.ok(f.store.get('repo_refs', ref.repo_id)?.removed_at !== undefined, '记录还在')
  assert.ok(ok(await projects.removeRepo({ projectId: p.project_id, repoId: ref.repo_id })).removed_at !== undefined, '重复移除幂等')
  const again = ok(await projects.addRepo({ projectId: p.project_id, path: dir('ref') }))
  assert.equal(again.repo_id, ref.repo_id)
  assert.equal(again.removed_at, undefined)
  const primary = (await projects.listProjects({}))[0]?.primary
  assert.equal(code(await projects.removeRepo({ projectId: p.project_id, repoId: primary?.repo_id ?? '' })), 'repo_is_primary')
  assert.equal(code(await projects.removeRepo({ projectId: p.project_id, repoId: 'rep_none' })), 'repo_not_found')
}))

test('改主目录：没有派工时可改，repo_id 不变；不能改成本项目的参考仓或别的项目的主目录', () => withCtx(async ({ projects, dir }) => {
  const p = ok(await projects.createProject({ path: dir('a'), idempotencyKey: 'k1' }))
  const before = p.primary?.repo_id
  const b = dir('b')
  const moved = ok(await projects.setPrimaryRepo({ projectId: p.project_id, path: b }))
  assert.equal(moved.repo_id, before)
  assert.equal(moved.resolved_path, b)
  assert.equal(moved.display_name, 'b')
  ok(await projects.addRepo({ projectId: p.project_id, path: dir('ref') }))
  assert.equal(code(await projects.setPrimaryRepo({ projectId: p.project_id, path: dir('ref') })), 'repo_is_reference')
  ok(await projects.createProject({ path: dir('other'), idempotencyKey: 'k2' }))
  assert.equal(code(await projects.setPrimaryRepo({ projectId: p.project_id, path: dir('other') })), 'primary_in_use')
  assert.equal(code(await projects.setPrimaryRepo({ projectId: 'prj_none', path: b })), 'project_not_found')
}))

for (const [name, over] of [
  ['已提交', {}],
  ['正在交付', { state: 'pending_start', submitted_at: undefined }],
  ['交付结果不明', { state: 'failed', failure_code: 'delivery_unknown', submitted_at: undefined }],
] as const) {
  test(`主目录锁定（${name}）：原目录还在时拒绝，记录不变`, () => withCtx(async ({ f, projects, dir }) => {
    const p = ok(await projects.createProject({ path: dir('a'), idempotencyKey: 'k1' }))
    await seedDispatch(f, p.project_id, over as Partial<Dispatch>)
    assert.equal(code(await projects.setPrimaryRepo({ projectId: p.project_id, path: dir('b') })), 'project_workspace_locked')
    assert.equal(basename((await projects.listProjects({}))[0]?.primary?.resolved_path ?? ''), 'a')
  }))
}

test('主目录不锁：只有 proposed、或交付前就失败的派工', () => withCtx(async ({ f, projects, dir }) => {
  const p = ok(await projects.createProject({ path: dir('a'), idempotencyKey: 'k1' }))
  await seedDispatch(f, p.project_id, { state: 'proposed', submitted_at: undefined } as Partial<Dispatch>)
  ok(await projects.setPrimaryRepo({ projectId: p.project_id, path: dir('b') }))
  await seedDispatch(f, p.project_id, { state: 'failed', failure_code: 'start_interrupted', submitted_at: undefined } as Partial<Dispatch>)
  ok(await projects.setPrimaryRepo({ projectId: p.project_id, path: dir('c') }))
}))

test('主目录被移走（用户裁决）：已派工也允许改到新路径，改完回到锁定', () => withCtx(async ({ f, projects, dir, root }) => {
  const a = dir('a')
  const p = ok(await projects.createProject({ path: a, idempotencyKey: 'k1' }))
  await seedDispatch(f, p.project_id)
  const moved = join(root, 'moved')
  renameSync(a, moved)
  assert.equal(ok(await projects.setPrimaryRepo({ projectId: p.project_id, path: moved })).resolved_path, moved)
  // 改完之后目录在，又回到锁定
  assert.equal(code(await projects.setPrimaryRepo({ projectId: p.project_id, path: dir('c') })), 'project_workspace_locked')
}))

test('读不到不等于移走：权限错误不解锁主目录（只有目录确实不存在才算）', { skip: process.getuid?.() === 0 ? 'root 不受权限限制' : false }, () => withCtx(async ({ f, projects, dir }) => {
  const parent = dir('locked-parent')
  const inner = join(parent, 'repo')
  mkdirSync(inner)
  const p = ok(await projects.createProject({ path: inner, idempotencyKey: 'k1' }))
  await seedDispatch(f, p.project_id)
  chmodSync(parent, 0o000)
  try {
    assert.equal(await directoryGone(inner), false, 'EACCES 不算移走')
    assert.equal(code(await projects.setPrimaryRepo({ projectId: p.project_id, path: dir('b') })), 'project_workspace_locked')
  } finally { chmodSync(parent, 0o755) }
  rmSync(inner, { recursive: true })
  assert.equal(await directoryGone(inner), true, '真不存在才算')
}))

test('归属按有效任务：转成任务前的派工（快照上没有 task_id）也算锁定（#38）', () => withCtx(async ({ f, projects, dir }) => {
  const p = ok(await projects.createProject({ path: dir('a'), idempotencyKey: 'k1' }))
  await seedDispatch(f, p.project_id, { task_id: undefined } as Partial<Dispatch>)
  assert.equal(code(await projects.setPrimaryRepo({ projectId: p.project_id, path: dir('b') })), 'project_workspace_locked')
}))

test('并发：锁定判定在派工队列内——排在前面的首派写入之后，改主目录看得到', () => withCtx(async ({ f, dir }) => {
  const queue = new SerialQueue()
  const projects = new ProjectService({ store: f.store, now: f.now, inDispatchQueue: task => queue.run(task) })
  const p = ok(await projects.createProject({ path: dir('a'), idempotencyKey: 'k1' }))
  let release: () => void = () => undefined
  const firstDispatch = queue.run(async () => { await new Promise<void>(r => { release = r }); await seedDispatch(f, p.project_id, { state: 'pending_start', submitted_at: undefined } as Partial<Dispatch>) })
  const target = dir('b')
  const change = projects.setPrimaryRepo({ projectId: p.project_id, path: target })
  await new Promise(r => setTimeout(r, 20))
  release()
  await firstDispatch
  assert.equal(code(await change), 'project_workspace_locked')
}))

test('F012-CODE-012：检查到原目录不在之后、进队列之前主目录又被改过，不凭旧结果解锁', () => withCtx(async ({ f, dir, root }) => {
  const a = dir('a')
  let beforeQueue: () => Promise<void> = () => Promise.resolve()
  const queue = new SerialQueue()
  const projects = new ProjectService({ store: f.store, now: f.now, inDispatchQueue: async task => { await beforeQueue(); return queue.run(task) } })
  const p = ok(await projects.createProject({ path: a, idempotencyKey: 'k1' }))
  await seedDispatch(f, p.project_id)
  renameSync(a, join(root, 'moved'))
  // 别的请求抢先把主目录改到 c（c 在）：这次检查的「a 不在」已不再说明当前主目录。
  const c = dir('c')
  beforeQueue = async () => {
    const primary = f.store.list('repo_refs').find(r => r.project_id === p.project_id && r.role === 'primary')
    assert.ok(primary)
    await f.store.put('repo_refs', { ...primary, resolved_path: c, display_name: 'c' })
  }
  assert.equal(code(await projects.setPrimaryRepo({ projectId: p.project_id, path: dir('d') })), 'project_workspace_locked')
  assert.equal(basename((await projects.listProjects({}))[0]?.primary?.resolved_path ?? ''), 'c', '记录不变')
}))

test('F012-CODE-001：listRepos 的主目录行带锁定状态（与 setPrimaryRepo 同一谓词），参考仓行不带', () => withCtx(async ({ f, projects, dir }) => {
  const p = ok(await projects.createProject({ path: dir('a'), idempotencyKey: 'k1' }))
  ok(await projects.addRepo({ projectId: p.project_id, path: dir('ref') }))
  const lockOf = async (): Promise<readonly (readonly [string, boolean | undefined])[]> =>
    (await projects.listRepos({ projectId: p.project_id })).map(r => [r.role, r.primary_locked] as const)
  assert.deepEqual(await lockOf(), [['primary', undefined], ['reference', undefined]], '没派过工：可改')
  await seedDispatch(f, p.project_id, { state: 'proposed', submitted_at: undefined } as Partial<Dispatch>)
  assert.deepEqual(await lockOf(), [['primary', undefined], ['reference', undefined]], '只有 proposed：不锁')
  await seedDispatch(f, p.project_id, { state: 'pending_start', submitted_at: undefined } as Partial<Dispatch>)
  assert.deepEqual(await lockOf(), [['primary', true], ['reference', undefined]], '正在交付：锁定')
  assert.equal(code(await projects.setPrimaryRepo({ projectId: p.project_id, path: dir('b') })), 'project_workspace_locked', '与写入同口径')
}))

test('listRepos：带状态与所属项目；路径不在如实标；不传项目列全部（F013 用）；已移除不列', () => withCtx(async ({ projects, dir, root }) => {
  const a = dir('a')
  const p = ok(await projects.createProject({ title: '甲', path: a, idempotencyKey: 'k1' }))
  const ref = dir('ref')
  ok(await projects.addRepo({ projectId: p.project_id, path: ref }))
  ok(await projects.createProject({ title: '乙', path: dir('z'), idempotencyKey: 'k2' }))
  rmSync(ref, { recursive: true })
  const rows: readonly ProjectRepoView[] = await projects.listRepos({ projectId: p.project_id })
  assert.deepEqual(rows.map(r => [r.role, r.status, r.project_title]).sort(), [['primary', 'available', '甲'], ['reference', 'missing', '甲']].sort())
  assert.equal((await projects.listRepos({})).length, 3)
  assert.ok(root.length > 0)
}))

test('写入只经 CoreStore（坏值被拒，#11）', () => withCtx(async ({ f, projects, dir }) => {
  const p = ok(await projects.createProject({ title: 'A', path: dir('a'), idempotencyKey: 'k1' }))
  await assert.rejects(f.store.put('projects', { ...f.store.get('projects', p.project_id), state: 'gone' } as never))
  assert.equal(f.store.get('projects', p.project_id)?.state, 'active')
}))

// ── F042 T008（`FR-009` / `DR-002` / `DR-003` / `IR-004`、`AC-009`）：可选 emoji 图标 ─────────────────────────

test('F042：新建项目可带图标；不带时字段缺省（不存空串）', () => withCtx(async ({ f, projects, dir }) => {
  const a = ok(await projects.createProject({ path: dir('a'), icon: '🚀', idempotencyKey: 'k1' }))
  assert.equal(a.icon, '🚀')
  assert.equal(f.store.get('projects', a.project_id)?.icon, '🚀')
  const b = ok(await projects.createProject({ path: dir('b'), idempotencyKey: 'k2' }))
  assert.equal('icon' in (f.store.get('projects', b.project_id) as object), false)
  assert.equal(code(await projects.createProject({ path: dir('c'), icon: 'ab', idempotencyKey: 'k3' })), 'invalid_input')
  assert.equal(code(await projects.createProject({ path: dir('c'), icon: '', idempotencyKey: 'k4' })), 'invalid_input')
  assert.equal(f.store.list('projects').length, 2, '非法图标什么都不写')
}))

test('F042：updateProject 的 icon——字符串设置、null 删字段、缺省不变；非法值拒绝且不改记录', () => withCtx(async ({ f, projects, dir }) => {
  const p = ok(await projects.createProject({ title: '甲', path: dir('a'), idempotencyKey: 'k1' }))
  assert.equal(ok(await projects.updateProject({ projectId: p.project_id, icon: '📦' })).icon, '📦')
  assert.equal(ok(await projects.updateProject({ projectId: p.project_id, title: '乙' })).icon, '📦', '缺省不变')
  for (const bad of ['🚀🚀', 'x', '', 42 as never]) {
    assert.equal(code(await projects.updateProject({ projectId: p.project_id, icon: bad })), 'invalid_input', String(bad))
  }
  assert.equal(f.store.get('projects', p.project_id)?.icon, '📦')
  const cleared = ok(await projects.updateProject({ projectId: p.project_id, icon: null }))
  assert.equal(cleared.icon, undefined)
  assert.equal('icon' in (f.store.get('projects', p.project_id) as object), false, 'null 删掉字段，不存空串或 null')
  assert.equal(f.store.get('projects', p.project_id)?.title, '乙')
}))

test('F042：没有图标的旧项目照常读出，读不改写记录', () => withCtx(async ({ f, projects }) => {
  const legacy = { project_id: 'prj_legacy', title: '旧', state: 'active', created_at: AT, updated_at: AT } as const
  await f.store.put('projects', legacy)
  const listed = (await projects.listProjects({})).find(p => p.project_id === 'prj_legacy')
  assert.equal(listed?.icon, undefined)
  assert.deepEqual(f.store.get('projects', 'prj_legacy'), legacy)
}))

test('F042 DR-003：幂等派生不含 icon——同键重试只换图标不算冲突，返回已建项目、图标以首次为准', () => withCtx(async ({ f, projects, dir }) => {
  const d = dir('a')
  const first = ok(await projects.createProject({ path: d, icon: '🚀', idempotencyKey: 'k1' }))
  const retry = ok(await projects.createProject({ path: d, icon: '📦', idempotencyKey: 'k1' }))
  assert.equal(retry.project_id, first.project_id)
  assert.equal(retry.icon, '🚀')
  const noIcon = ok(await projects.createProject({ path: d, idempotencyKey: 'k1' }))
  assert.equal(noIcon.project_id, first.project_id)
  assert.equal(f.store.list('projects').length, 1)
}))

// ── F042 T007（`IR-001`、`AC-002`）：四个入口共用规整与校验，存的仍是真实路径 ──────────────────────────────

async function withWslCtx(run: (c: Ctx & { readonly home: string }) => Promise<void>): Promise<void> {
  const f = await coreFixture()
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'f042-project-')))
  const home = join(root, 'home')
  mkdirSync(home)
  const queue = new SerialQueue()
  const projects = new ProjectService({ store: f.store, now: f.now, inDispatchQueue: task => queue.run(task), pathEnv: { wsl: { distro: 'Ubuntu-26.04' }, home } })
  const dir = (name: string): string => { const p = join(root, name); mkdirSync(p, { recursive: true }); return p }
  try { await run({ f, projects, root, dir, home }) } finally { await f.close(); rmSync(root, { recursive: true, force: true }) }
}
const uncOf = (path: string): string => `\\\\wsl.localhost\\UBUNTU-26.04${path.replaceAll('/', '\\')}\\`

test('F042：createProject / addRepo / setPrimaryRepo 收 UNC、file://、~ 写法，存真实路径；名称取规整后的目录名', () => withWslCtx(async ({ projects, dir, home }) => {
  const a = dir('a')
  const made = ok(await projects.createProject({ path: uncOf(a), idempotencyKey: 'k1' }))
  assert.equal(made.primary?.resolved_path, a)
  assert.equal(made.title, 'a')
  const ref = dir('my ref')
  const added = ok(await projects.addRepo({ projectId: made.project_id, path: `file://${ref.replaceAll(' ', '%20')}/` }))
  assert.equal(added.resolved_path, ref)
  assert.equal(added.display_name, 'my ref')
  mkdirSync(join(home, 'b'))
  const moved = ok(await projects.setPrimaryRepo({ projectId: made.project_id, path: '~/b' }))
  assert.equal(moved.resolved_path, join(home, 'b'))
}))

test('F042：四个入口按同一张码表拒绝——危险根、他发行版、盘符、读不到，什么都不写', () => withWslCtx(async ({ f, projects, dir, home }) => {
  const p = ok(await projects.createProject({ path: dir('a'), idempotencyKey: 'k0' }))
  const before = { projects: f.store.list('projects').length, repos: f.store.list('repo_refs').length }
  const cases = [['/etc', 'dangerous_root'], [home, 'dangerous_root'], ['\\\\wsl$\\Debian\\home\\u', 'wsl_other_distro'], ['C:\\work', 'windows_drive_path'], ['\\\\nas\\share', 'unc_unsupported']] as const
  for (const [path, expected] of cases) {
    assert.equal(code(await projects.createProject({ path, idempotencyKey: `k-${path}` })), expected, `createProject ${path}`)
    assert.equal(code(await projects.addRepo({ projectId: p.project_id, path })), expected, `addRepo ${path}`)
    assert.equal(code(await projects.setPrimaryRepo({ projectId: p.project_id, path })), expected, `setPrimaryRepo ${path}`)
    assert.equal(code(await projects.inspectProjectDir({ path })), expected, `inspectProjectDir ${path}`)
  }
  assert.deepEqual({ projects: f.store.list('projects').length, repos: f.store.list('repo_refs').length }, before)
}))

test('F042：path_not_readable 从 path_not_found 拆出（上级不可进入）', { skip: process.getuid?.() === 0 ? 'root 不受权限限制' : false }, () => withWslCtx(async ({ projects, dir }) => {
  const parent = dir('locked')
  mkdirSync(join(parent, 'repo'))
  chmodSync(parent, 0o000)
  try {
    assert.equal(code(await projects.createProject({ path: join(parent, 'repo'), idempotencyKey: 'k1' })), 'path_not_readable')
  } finally { chmodSync(parent, 0o755) }
}))


test('BUG-20261211012：软删不移除目录，释放路径，已有任务或会话只能归档', () => withCtx(async ({ f, projects, dir }) => {
  const path = dir('empty')
  writeFileSync(join(path, 'keep.txt'), 'keep')
  const empty = ok(await projects.createProject({ path, idempotencyKey: 'old' }))
  const deleted = ok(await projects.deleteProject({ projectId: empty.project_id }))
  assert.ok(deleted.deleted_at)
  assert.equal(realpathSync(join(path, 'keep.txt')), join(path, 'keep.txt'))
  assert.equal((await projects.listProjects({ includeArchived: true })).some(p => p.project_id === empty.project_id), false)
  assert.equal((await projects.listRepos({ projectId: empty.project_id })).length, 0)
  assert.equal(code(await projects.setProjectArchived({ projectId: empty.project_id, archived: false })), 'project_not_found')
  const replacement = ok(await projects.createProject({ path, idempotencyKey: 'new' }))
  assert.notEqual(replacement.project_id, empty.project_id)
  await seedDispatch(f, replacement.project_id)
  assert.equal(code(await projects.deleteProject({ projectId: replacement.project_id })), 'invalid_input')
  const roomProject = ok(await projects.createProject({ path: dir('room'), idempotencyKey: 'room' }))
  await f.store.put('rooms', { room_id: 'rom_solo', project_id: roomProject.project_id, title: '历史会话', state: 'ended', created_at: AT })
  assert.equal(code(await projects.deleteProject({ projectId: roomProject.project_id })), 'invalid_input')
}))
