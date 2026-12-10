/**
 * F012 T008（`IR-001`、`DR-005` / `DR-006`）—— Remote 门面（经构建产物与真实 Cordis）与投影字段。
 * 任务行、Room 行的项目都经有效任务取；拒绝一律结构化，不抛错。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { hostname, tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'

import { freezeCombo } from '@qiaozhi/orkest-contracts'
import * as CoreStorage from '@qiaozhi/orkest-core-storage'
import { Context } from '@deepseek-ai/cordis'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'

import { bootRealDomain, tempRoot } from '../../core-storage/tests/support/real-domain.ts'
import { FakeExecutors } from './support/fake-executors.ts'

const LIB = new URL('../lib/index.js', import.meta.url)
const CODEX = freezeCombo({ executorId: 'codex', model: 'gpt-5-codex' }, { adapter: 'Codex' })

type Svc = Record<string, (...args: never[]) => unknown>
const call = <T>(svc: Svc, name: string, input: unknown): Promise<T> => (svc[name] as (i: unknown) => Promise<T>)(input)
async function waitFor<T>(get: () => T | undefined): Promise<T> {
  for (let i = 0; i < 300; i++) { const v = get(); if (v !== undefined) return v; await new Promise(r => setTimeout(r, 10)) }
  throw new Error('service never became available')
}

async function boot(opts: { subprocess?: boolean } = {}) {
  assert.ok(existsSync(LIB), 'core-service 未构建：先 pnpm --filter @qiaozhi/orkest-core-service build')
  const tmp = await tempRoot()
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'f012-remote-')))
  const domain = await bootRealDomain(tmp.root)
  const executors = new FakeExecutors()
  executors.local = (orig => async () => { const r = await orig(); return { ...r, adapters: r.adapters.map(a => ({ ...a, available: true })) } })(executors.local.bind(executors))
  for (const name of ['orkestExecutors', 'orkestRuntimes', 'sessionPersistence']) domain.ctx.provide(name)
  domain.ctx.set('orkestExecutors', executors)
  domain.ctx.set('orkestRuntimes', executors)
  domain.ctx.set('sessionPersistence', { async open(id: string) { return { async read() { return { events: await executors.readSessionEvents(id).catch(() => []) } }, async close() { /* 替身 */ } } } })
  if (opts.subprocess === true) { domain.ctx.provide('subprocess'); domain.ctx.set('subprocess', new LocalSubprocessRuntime(new Context())) }
  await domain.ctx.plugin(CoreStorage)
  await domain.ctx.plugin(await import(LIB.href), { workspace: root })
  const get = (name: string) => waitFor(() => domain.ctx.get(name) as Svc | undefined)
  const s = { tasks: await get('orkestTasks'), rooms: await get('orkestRooms'), projection: await get('orkestProjection'), projects: await get('orkestProjects') }
  for (let i = 0; i < 300 && !Array.isArray(await call(s.projects, 'listProjects', {})); i++) await new Promise(r => setTimeout(r, 10))
  const dir = (name: string): string => { const p = join(root, name); mkdirSync(p, { recursive: true }); return p }
  return { ...s, dir, close: async () => { await domain.dispose(); await tmp.cleanup(); rmSync(root, { recursive: true, force: true }) } }
}

/** 会话行的 Remote 是推流（`watchRoomList`）：先推一帧当前状态，取完就断开。 */
async function roomRows<T>(projection: Svc): Promise<readonly T[]> {
  const controller = new AbortController()
  const stream = (projection['watchRoomList'] as (i: unknown, signal: AbortSignal) => AsyncIterable<readonly T[]>)({}, controller.signal)
  try {
    for await (const frame of stream) return frame
    throw new Error('watchRoomList 没有推任何一帧')
  } finally { controller.abort() }
}

const isRejection = (v: unknown): v is { ok: false; code: string } => typeof v === 'object' && v !== null && (v as { ok?: unknown }).ok === false
const codeOf = (v: unknown): string | undefined => (isRejection(v) ? v.code : undefined)
interface PView { readonly project_id: string; readonly title: string; readonly state: string; readonly primary?: { readonly repo_id: string; readonly resolved_path: string }; readonly references: readonly { readonly repo_id: string }[] }

test('orkestProjects：项目与代码仓全流程，错误结构化', async () => {
  const s = await boot()
  try {
    const main = s.dir('main')
    const made = await call<PView>(s.projects, 'createProject', { title: '甲', path: main, idempotencyKey: 'k1' })
    assert.equal(made.primary?.resolved_path, main)
    assert.equal(codeOf(await call(s.projects, 'createProject', { path: join(main, 'nope'), idempotencyKey: 'k2' })), 'path_not_found')
    assert.equal((await call<PView>(s.projects, 'updateProject', { projectId: made.project_id, title: '乙' })).title, '乙')
    const ref = await call<{ repo_id: string }>(s.projects, 'addRepo', { projectId: made.project_id, path: s.dir('ref') })
    assert.equal((await call<readonly { repo_id: string; status: string }[]>(s.projects, 'listRepos', { projectId: made.project_id })).length, 2)
    await call(s.projects, 'removeRepo', { projectId: made.project_id, repoId: ref.repo_id })
    assert.equal((await call<readonly PView[]>(s.projects, 'listProjects', {}))[0]?.references.length, 0)
    const b = s.dir('b')
    assert.equal((await call<{ resolved_path: string }>(s.projects, 'setPrimaryRepo', { projectId: made.project_id, path: b })).resolved_path, b)
    assert.equal((await call<PView>(s.projects, 'setProjectArchived', { projectId: made.project_id, archived: true })).state, 'archived')
    assert.deepEqual(await call(s.projects, 'listProjects', {}), [])
    assert.equal((await call<readonly PView[]>(s.projects, 'listProjects', { includeArchived: true })).length, 1)
  } finally { await s.close() }
})

test('BUG-20261109002：inspectProjectDir 经 Remote 只读检查——git、可写、占用；路径错误结构化', async () => {
  const s = await boot()
  try {
    const repo = s.dir('repo')
    mkdirSync(join(repo, '.git'))
    const fresh = await call<{ git: { kind: string }; writable: boolean; name: string; in_use_by?: unknown }>(s.projects, 'inspectProjectDir', { path: repo })
    assert.deepEqual([fresh.git.kind, fresh.writable, fresh.name, fresh.in_use_by], ['repo_root', true, 'repo', undefined])
    assert.equal(codeOf(await call(s.projects, 'inspectProjectDir', { path: join(repo, 'nope') })), 'path_not_found')
    assert.deepEqual(await call(s.projects, 'listProjects', {}), [], '检查不建项目')
    const made = await call<PView>(s.projects, 'createProject', { title: '甲', path: repo, idempotencyKey: 'k1' })
    assert.deepEqual((await call<{ in_use_by?: unknown }>(s.projects, 'inspectProjectDir', { path: repo })).in_use_by, { project_id: made.project_id, title: '甲' })
  } finally { await s.close() }
})

test('F042 IR-002：inspectProjectDir 经 Remote 透传 entry / projectId——冲突与写入口同码；缺 projectId 结构化拒绝；危险根', async () => {
  const s = await boot()
  try {
    const main = s.dir('main')
    const made = await call<PView>(s.projects, 'createProject', { title: '甲', path: main, idempotencyKey: 'k1' })
    assert.equal(codeOf(await call(s.projects, 'inspectProjectDir', { path: main, entry: 'add_repo', projectId: made.project_id })), 'repo_is_primary')
    assert.equal(codeOf(await call(s.projects, 'inspectProjectDir', { path: main, entry: 'add_repo' })), 'invalid_input')
    const ref = s.dir('ref')
    await call(s.projects, 'addRepo', { projectId: made.project_id, path: ref })
    assert.equal(codeOf(await call(s.projects, 'inspectProjectDir', { path: ref, entry: 'set_primary', projectId: made.project_id })), 'repo_is_reference')
    assert.equal((await call<{ resolved_path: string }>(s.projects, 'inspectProjectDir', { path: `${s.dir('free')}/`, entry: 'set_primary', projectId: made.project_id })).resolved_path, s.dir('free'))
    assert.equal(codeOf(await call(s.projects, 'inspectProjectDir', { path: '/usr' })), 'dangerous_root')
  } finally { await s.close() }
})

test('F042 IR-004：图标经 Remote 设置与清除（null 删字段）；非法值结构化拒绝', async () => {
  const s = await boot()
  try {
    const made = await call<PView & { icon?: string }>(s.projects, 'createProject', { path: s.dir('main'), icon: '🚀', idempotencyKey: 'k1' })
    assert.equal(made.icon, '🚀')
    assert.equal((await call<{ icon?: string }>(s.projects, 'updateProject', { projectId: made.project_id, icon: '📦' })).icon, '📦')
    assert.equal(codeOf(await call(s.projects, 'updateProject', { projectId: made.project_id, icon: 'xy' })), 'invalid_input')
    const cleared = await call<object>(s.projects, 'updateProject', { projectId: made.project_id, icon: null })
    assert.equal('icon' in cleared, false)
  } finally { await s.close() }
})

test('F042 IR-003：projectGitStatus / projectFileDiff 经 Remote——宿主没有 subprocess 时 git_unavailable；白名单不过结构化拒绝', async () => {
  const s = await boot()
  try {
    const main = s.dir('main')
    writeFileSync(join(main, 'a.txt'), 'a\n')
    const made = await call<PView>(s.projects, 'createProject', { path: main, idempotencyKey: 'k1' })
    const repoId = made.primary?.repo_id as string
    assert.equal(codeOf(await call(s.projects, 'projectGitStatus', { projectId: made.project_id, repoId })), 'git_unavailable')
    assert.equal(codeOf(await call(s.projects, 'projectFileDiff', { projectId: made.project_id, repoId, path: '../a.txt' })), 'path_outside_root')
    assert.equal(codeOf(await call(s.projects, 'projectFileDiff', { projectId: made.project_id, repoId, path: 'a.txt' })), 'git_unavailable')
    assert.equal(codeOf(await call(s.projects, 'projectGitStatus', { projectId: 'prj_none', repoId })), 'project_not_found')
  } finally { await s.close() }
})

test('F042 IR-003：宿主有 subprocess 时经 Remote 读到分支与改动', async () => {
  // 私有对象目录落在 <DSH_HOME>/orkest/workspace-snapshots：指到临时目录，不碰日用 ~/.dsh
  const savedHome = process.env.DSH_HOME
  const dshHome = mkdtempSync(join(tmpdir(), 'f042-dsh-home-'))
  process.env.DSH_HOME = dshHome
  const s = await boot({ subprocess: true })
  try {
    const repo = s.dir('repo')
    const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@e', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@e' }
    for (const args of [['init', '-q', '-b', 'main'], ['commit', '-q', '--allow-empty', '-m', 'init']]) spawnSync('git', args, { cwd: repo, env })
    writeFileSync(join(repo, 'new.txt'), 'n\n')
    const made = await call<PView>(s.projects, 'createProject', { path: repo, idempotencyKey: 'k1' })
    const st = await call<{ branch: string; changed: { path: string; kind: string }[]; count: number }>(s.projects, 'projectGitStatus', { projectId: made.project_id, repoId: made.primary?.repo_id })
    assert.equal(st.branch, 'main')
    assert.deepEqual(st.changed, [{ path: 'new.txt', kind: 'untracked' }])
    assert.equal(st.count, 1)
  } finally {
    await s.close()
    if (savedHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = savedHome
    rmSync(dshHome, { recursive: true, force: true })
  }
})

test('orkestProjects：文件接口；穿越结构化拒绝', async () => {
  const s = await boot()
  try {
    const main = s.dir('main')
    writeFileSync(join(main, 'a.txt'), 'hello')
    const made = await call<PView>(s.projects, 'createProject', { path: main, idempotencyKey: 'k1' })
    const at = { projectId: made.project_id, repoId: made.primary?.repo_id }
    assert.deepEqual((await call<{ entries: readonly { name: string }[] }>(s.projects, 'listProjectDir', { ...at, path: '' })).entries.map(e => e.name), ['a.txt'])
    assert.equal((await call<{ content: string }>(s.projects, 'readProjectFile', { ...at, path: 'a.txt' })).content, 'hello')
    assert.equal(codeOf(await call(s.projects, 'readProjectFile', { ...at, path: '../x' })), 'path_outside_root')
  } finally { await s.close() }
})

test('orkestTasks：createTask 带项目、setTaskProject；任务行投影带项目，改名跟随；Room 行经有效任务取', async () => {
  const s = await boot()
  try {
    const made = await call<PView>(s.projects, 'createProject', { title: '甲', path: s.dir('main'), idempotencyKey: 'k1' })
    const created = await call<{ task: { task_id: string; project_id?: string }; room: { room_id: string; project_id?: string } }>(s.tasks, 'createTask', { goal: 'g', idempotencyKey: 't1', projectId: made.project_id })
    assert.equal(created.task.project_id, made.project_id)
    assert.equal(created.room.project_id, undefined)
    type Row = { readonly taskId?: string; readonly roomId?: string; readonly projectId?: string; readonly projectTitle?: string }
    const taskRow = async (): Promise<Row | undefined> => (await call<readonly Row[]>(s.projection, 'taskList', {})).find(r => r.taskId === created.task.task_id)
    const roomRow = async (): Promise<Row | undefined> => (await roomRows<Row>(s.projection)).find(r => r.roomId === created.room.room_id)
    assert.deepEqual([(await taskRow())?.projectId, (await taskRow())?.projectTitle], [made.project_id, '甲'])
    assert.deepEqual([(await roomRow())?.projectId, (await roomRow())?.projectTitle], [made.project_id, '甲'])
    await call(s.projects, 'updateProject', { projectId: made.project_id, title: '改名了' })
    assert.equal((await taskRow())?.projectTitle, '改名了')
    assert.equal((await roomRow())?.projectTitle, '改名了')
    assert.equal(codeOf(await call(s.tasks, 'createTask', { goal: 'g', idempotencyKey: 't2', projectId: 'prj_none' })), 'project_not_found')
    // 去掉项目：两行都没有项目。
    assert.equal(codeOf(await call(s.tasks, 'setTaskProject', { taskId: created.task.task_id })), undefined)
    assert.deepEqual([(await taskRow())?.projectId, (await taskRow())?.projectTitle], [undefined, undefined])
    assert.equal((await roomRow())?.projectId, undefined)
    assert.equal(codeOf(await call(s.tasks, 'setTaskProject', { taskId: 'tsk_none', projectId: made.project_id })), 'task_not_found')
  } finally { await s.close() }
})

test('独立会话没有项目（Q-003）：startRoom 的行不带项目', async () => {
  const s = await boot()
  try {
    const started = await call<{ room: { room_id: string } }>(s.rooms, 'startRoom', { body: '聊聊', mentions: [{ comboRef: CODEX.comboRef }], mode: 'discuss', clientMessageId: 'c-1', idempotencyKey: 'r1' })
    assert.ok(!isRejection(started), JSON.stringify(started))
    const row = (await roomRows<{ roomId: string; projectId?: string }>(s.projection)).find(r => r.roomId === started.room.room_id)
    assert.ok(row !== undefined, '行要在')
    assert.equal(row.projectId, undefined)
  } finally { await s.close() }
})

test('BUG-20261201001：runtimeHost 经 Remote——写明运行时所在机器（主机名非空、盘只在 WSL 下有）', async () => {
  const s = await boot()
  try {
    const host = await call<{ hostname: string; wsl?: { distro?: string }; drives: readonly { letter: string; path: string }[] }>(s.projects, 'runtimeHost', {})
    assert.equal(isRejection(host), false)
    assert.equal(host.hostname, hostname())
    assert.ok(Array.isArray(host.drives))
    if (host.wsl === undefined) assert.deepEqual(host.drives, [], '不在 WSL 里不列 Windows 盘')
    for (const d of host.drives) { assert.match(d.letter, /^[A-Z]$/u); assert.ok(d.path.startsWith('/')) }
  } finally { await s.close() }
})
