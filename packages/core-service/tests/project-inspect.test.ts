/**
 * BUG-20261109002 —— 新建项目选中目录即检查（`inspectProjectDir`）：路径校验同 `createProject`，另报可写、是否 git 仓库、是否已被占用。
 *
 * 只读：不写任何记录、不在目录里落文件；git 只看 `.git` 在不在（目录或 worktree 的文件），不跑 git 进程（#30）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { ProjectService } from '../src/project-service.ts'
import type { ProjectDirInspection } from '../src/project-service.ts'
import { SerialQueue } from '../src/queue.ts'
import type { Rejection } from '../src/dispatch-types.ts'
import { coreFixture } from './support/core.ts'
import type { CoreFixture } from './support/core.ts'

interface Ctx { readonly f: CoreFixture; readonly projects: ProjectService; readonly root: string; dir(name: string): string }

async function withCtx(run: (c: Ctx) => Promise<void>): Promise<void> {
  const f = await coreFixture()
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'bug002-inspect-')))
  const queue = new SerialQueue()
  const projects = new ProjectService({ store: f.store, now: f.now, inDispatchQueue: task => queue.run(task) })
  const dir = (name: string): string => { const p = join(root, name); mkdirSync(p, { recursive: true }); return p }
  try { await run({ f, projects, root, dir }) } finally { await f.close(); rmSync(root, { recursive: true, force: true }) }
}

const isRejection = (v: unknown): v is Rejection => typeof v === 'object' && v !== null && (v as { ok?: unknown }).ok === false
function ok(v: ProjectDirInspection | Rejection): ProjectDirInspection {
  if (isRejection(v)) throw new Error(`被拒：${v.code} ${v.message}`)
  return v
}
const code = (v: unknown): string | undefined => (isRejection(v) ? v.code : undefined)

test('路径校验与新建同口径：空、相对路径、不存在、不是目录都给原因', () => withCtx(async ({ projects, root }) => {
  writeFileSync(join(root, 'file.txt'), 'x')
  assert.equal(code(await projects.inspectProjectDir({ path: '' })), 'invalid_input')
  assert.equal(code(await projects.inspectProjectDir({ path: 'relative/dir' })), 'invalid_input')
  const gone = await projects.inspectProjectDir({ path: join(root, 'nope') })
  assert.equal(code(gone), 'path_not_found')
  assert.match((gone as Rejection).message, /nope/u)
  assert.equal(code(await projects.inspectProjectDir({ path: join(root, 'file.txt') })), 'path_not_directory')
}))

test('普通目录：不是 git 仓库、可写；名称取目录名，路径取真实路径（软链归一）', () => withCtx(async ({ projects, dir, root }) => {
  const plain = dir('plain')
  symlinkSync(plain, join(root, 'link'))
  const r = ok(await projects.inspectProjectDir({ path: join(root, 'link') }))
  assert.deepEqual(r.git, { kind: 'none' })
  assert.equal(r.writable, true)
  assert.equal(r.resolved_path, plain)
  assert.equal(r.name, 'link')
  assert.equal(r.in_use_by, undefined)
}))

test('git 判断：仓库根（.git 目录）、worktree（.git 文件）、仓库里的子目录指明仓库根', () => withCtx(async ({ projects, dir }) => {
  const repo = dir('repo')
  mkdirSync(join(repo, '.git'))
  const wt = dir('wt')
  writeFileSync(join(wt, '.git'), 'gitdir: /elsewhere/.git/worktrees/wt\n')
  const sub = dir('repo/packages/a')
  assert.deepEqual(ok(await projects.inspectProjectDir({ path: repo })).git, { kind: 'repo_root' })
  assert.deepEqual(ok(await projects.inspectProjectDir({ path: wt })).git, { kind: 'repo_root' })
  assert.deepEqual(ok(await projects.inspectProjectDir({ path: sub })).git, { kind: 'inside_repo', root: repo })
}))

test('已是未归档项目的主目录：指明被谁占用；归档后不算占用', () => withCtx(async ({ projects, dir }) => {
  const d = dir('taken')
  const p = await projects.createProject({ title: '老项目', path: d, idempotencyKey: 'k1' })
  assert.ok(!isRejection(p))
  const r = ok(await projects.inspectProjectDir({ path: d }))
  assert.deepEqual(r.in_use_by, { project_id: p.project_id, title: '老项目' })
  assert.ok(!isRejection(await projects.setProjectArchived({ projectId: p.project_id, archived: true })))
  assert.equal(ok(await projects.inspectProjectDir({ path: d })).in_use_by, undefined)
}))

test('只读目录如实报不可写', { skip: process.getuid?.() === 0 ? 'root 不受权限限制' : false }, () => withCtx(async ({ projects, dir }) => {
  const ro = dir('ro')
  chmodSync(ro, 0o555)
  try {
    assert.equal(ok(await projects.inspectProjectDir({ path: ro })).writable, false)
  } finally { chmodSync(ro, 0o755) }
}))

test('只读：不写任何记录，也不在目录与仓库里落文件', () => withCtx(async ({ f, projects, dir }) => {
  const repo = dir('repo2')
  mkdirSync(join(repo, '.git'))
  writeFileSync(join(repo, '.git', 'HEAD'), 'ref: refs/heads/main\n')
  const before = { projects: f.store.list('projects').length, repos: f.store.list('repo_refs').length, idem: f.store.list('idempotency').length }
  const files = (): string[] => readdirSync(repo, { recursive: true }).map(String).sort()
  const filesBefore = files()
  ok(await projects.inspectProjectDir({ path: repo }))
  assert.deepEqual({ projects: f.store.list('projects').length, repos: f.store.list('repo_refs').length, idem: f.store.list('idempotency').length }, before)
  assert.deepEqual(files(), filesBefore)
  assert.equal(readFileSync(join(repo, '.git', 'HEAD'), 'utf8'), 'ref: refs/heads/main\n')
}))

test('git 判断不跑 git 进程：检查实现只用 node:fs（#30 的 git 统一约束不被绕开）', () => {
  const src = readFileSync(new URL('../src/project-paths.ts', import.meta.url), 'utf8')
  assert.doesNotMatch(src, /child_process|subprocess|spawn|execFile/u)
})

// ── F042 T007（`IR-001` / `IR-002`、`AC-002`）：先规整再校验；`entry` / `projectId` 与写入口同一冲突判定 ─────────────

const WSL_ENV = { wsl: { distro: 'Ubuntu-26.04' }, home: '/nonexistent-home-of-server' }

async function withEnvCtx(run: (c: Ctx) => Promise<void>): Promise<void> {
  const f = await coreFixture()
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'f042-inspect-')))
  const queue = new SerialQueue()
  const projects = new ProjectService({ store: f.store, now: f.now, inDispatchQueue: task => queue.run(task), pathEnv: WSL_ENV })
  const dir = (name: string): string => { const p = join(root, name); mkdirSync(p, { recursive: true }); return p }
  try { await run({ f, projects, root, dir }) } finally { await f.close(); rmSync(root, { recursive: true, force: true }) }
}

const AT = '2026-11-12T09:00:00.000Z'
async function lockProject(f: CoreFixture, projectId: string): Promise<void> {
  await f.store.put('tasks', { task_id: 'tsk_1', goal: 'g', lifecycle: 'open', work_state: 'idle', pinned: false, starred: false, created_at: AT, updated_at: AT, project_id: projectId } as never)
  await f.store.put('rooms', { room_id: 'rom_1', task_id: 'tsk_1', title: 'r', state: 'active', created_at: AT })
  await f.store.put('dispatches', {
    dispatch_id: 'dsp_1', room_id: 'rom_1', task_id: 'tsk_1', origin: 'user', target_participant_id: 'par_1', combo_snapshot: {},
    instruction: 'i', context_sources: [], adoption: 'pending', state: 'settled', idempotency_key: 'idm_1', created_at: AT, submitted_at: AT,
  } as never)
}

const counts = (f: CoreFixture) => ({ projects: f.store.list('projects').length, repos: f.store.list('repo_refs').length, idem: f.store.list('idempotency').length })

test('F042：resolved_path 是规整后的真实路径（当前发行版 UNC、末尾分隔符）；危险根与他发行版、盘符当场拒', () => withEnvCtx(async ({ projects, dir }) => {
  const repo = dir('repo')
  const unc = `\\\\wsl.localhost\\ubuntu-26.04${repo.replaceAll('/', '\\')}\\`
  const r = ok(await projects.inspectProjectDir({ path: unc }))
  assert.equal(r.resolved_path, repo)
  assert.equal(r.name, 'repo')
  assert.equal(code(await projects.inspectProjectDir({ path: '/usr' })), 'dangerous_root')
  assert.equal(code(await projects.inspectProjectDir({ path: '\\\\wsl.localhost\\Debian\\home' })), 'wsl_other_distro')
  assert.equal(code(await projects.inspectProjectDir({ path: 'C:\\Users\\u' })), 'windows_drive_path')
}))

test('F042：entry 缺省与 create 一致（照旧以 in_use_by 报占用、不算拒绝）；未知 entry 与缺 projectId 报 invalid_input', () => withEnvCtx(async ({ projects, dir }) => {
  const d = dir('taken')
  const p = await projects.createProject({ title: '老项目', path: d, idempotencyKey: 'k1' })
  assert.ok(!isRejection(p))
  assert.deepEqual(ok(await projects.inspectProjectDir({ path: d })).in_use_by, { project_id: p.project_id, title: '老项目' })
  assert.deepEqual(ok(await projects.inspectProjectDir({ path: d, entry: 'create' })).in_use_by, { project_id: p.project_id, title: '老项目' })
  assert.equal(code(await projects.inspectProjectDir({ path: d, entry: 'add_repo' })), 'invalid_input')
  assert.equal(code(await projects.inspectProjectDir({ path: d, entry: 'set_primary' })), 'invalid_input')
  assert.equal(code(await projects.inspectProjectDir({ path: d, entry: 'bogus' as never, projectId: p.project_id })), 'invalid_input')
}))

test('F042：add_repo 的检查结果与 addRepo 一致——本项目主目录、已有参考仓、项目不存在；别的项目的主目录可作参考仓', () => withEnvCtx(async ({ f, projects, dir }) => {
  const a = dir('a')
  const ref = dir('ref')
  const other = dir('other')
  const p = await projects.createProject({ path: a, idempotencyKey: 'k1' })
  const q = await projects.createProject({ path: other, idempotencyKey: 'k2' })
  assert.ok(!isRejection(p) && !isRejection(q))
  assert.ok(!isRejection(await projects.addRepo({ projectId: p.project_id, path: ref })))
  const before = counts(f)
  for (const [path, projectId, expected] of [[a, p.project_id, 'repo_is_primary'], [ref, p.project_id, 'repo_duplicate'], [ref, 'prj_none', 'project_not_found']] as const) {
    assert.equal(code(await projects.inspectProjectDir({ path, entry: 'add_repo', projectId })), expected, path)
    assert.deepEqual(counts(f), before, '检查不写记录')
    assert.equal(code(await projects.addRepo({ projectId, path })), expected, `写入口同码：${path}`)
  }
  const usable = ok(await projects.inspectProjectDir({ path: other, entry: 'add_repo', projectId: p.project_id }))
  assert.equal(usable.in_use_by, undefined, '添加参考仓不报别的项目的主目录占用')
  assert.ok(!isRejection(await projects.addRepo({ projectId: p.project_id, path: other })))
}))

test('F042：set_primary 的检查结果与 setPrimaryRepo 一致——锁定、本项目参考仓、别的项目主目录；同一目录不算冲突', () => withEnvCtx(async ({ f, projects, dir }) => {
  const a = dir('a')
  const ref = dir('ref')
  const other = dir('other')
  const free = dir('free')
  const p = await projects.createProject({ path: a, idempotencyKey: 'k1' })
  const q = await projects.createProject({ title: '乙', path: other, idempotencyKey: 'k2' })
  assert.ok(!isRejection(p) && !isRejection(q))
  assert.ok(!isRejection(await projects.addRepo({ projectId: p.project_id, path: ref })))
  const before = counts(f)
  for (const [path, projectId, expected] of [[ref, p.project_id, 'repo_is_reference'], [other, p.project_id, 'primary_in_use'], [free, 'prj_none', 'project_not_found']] as const) {
    assert.equal(code(await projects.inspectProjectDir({ path, entry: 'set_primary', projectId })), expected, path)
    assert.equal(code(await projects.setPrimaryRepo({ projectId, path })), expected, `写入口同码：${path}`)
  }
  assert.deepEqual(counts(f), before)
  assert.equal(ok(await projects.inspectProjectDir({ path: a, entry: 'set_primary', projectId: p.project_id })).resolved_path, a, '同一目录：写入口原样返回，检查也不报冲突')
  assert.equal(ok(await projects.inspectProjectDir({ path: free, entry: 'set_primary', projectId: p.project_id })).in_use_by, undefined)
  await lockProject(f, p.project_id)
  assert.equal(code(await projects.inspectProjectDir({ path: free, entry: 'set_primary', projectId: p.project_id })), 'project_workspace_locked')
  assert.equal(code(await projects.setPrimaryRepo({ projectId: p.project_id, path: free })), 'project_workspace_locked')
  // 原目录确实不在了：两边同样解锁（同一判定）
  rmSync(a, { recursive: true })
  assert.equal(ok(await projects.inspectProjectDir({ path: free, entry: 'set_primary', projectId: p.project_id })).resolved_path, free)
  assert.equal(code(await projects.setPrimaryRepo({ projectId: p.project_id, path: free })), undefined)
}))
