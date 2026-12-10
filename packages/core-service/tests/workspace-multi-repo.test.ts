/**
 * F012 T011（`FR-007`、`DR-009`、`AC-006`、`NFR-002`；静默失效 #48；文档检视 F012-DOC-003）—— 快照按目录定位。
 *
 * `repoKey` 是公共 git 目录的哈希，同仓库的 worktree 相同，不能当工作树的键：否则两个项目指向同仓库的两个 worktree 时拍错目录，
 * 变更清单和交付件静默出错。全部用真实 git；重启用新后端实例模拟（内存缓存没了，只剩落盘的行）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { Context } from '@deepseek-ai/cordis'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'

import { executionIdOf } from '@qiaozhi/orkest-core-domain'

import { TaskService } from '../src/logic.ts'
import { ProjectService } from '../src/project-service.ts'
import { createGitSnapshotBackend } from '../src/workspace-git-backend.ts'
import type { SnapshotBackend } from '../src/workspace-backend.ts'
import { WorkspaceReader } from '../src/workspace-read.ts'
import { WorkspaceSnapshots } from '../src/workspace-snapshots.ts'
import { makeRepo, tempDir } from '../../workspace-snapshot/tests/helpers.ts'
import { CODEX, at, dispatchHarness } from './support/dispatch-harness.ts'

const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()

function backendOf(snapshotRoot: string): SnapshotBackend {
  return createGitSnapshotBackend({ subprocess: new LocalSubprocessRuntime(new Context()) as never, snapshotRoot })
}

async function tree(backend: SnapshotBackend, workspace: string): Promise<{ repo: Awaited<ReturnType<SnapshotBackend['locate']>>; located: Extract<Awaited<ReturnType<SnapshotBackend['locate']>>, { ok: true }>['repo'] }> {
  const repo = await backend.locate(workspace)
  assert.ok(repo.ok, JSON.stringify(repo))
  if (!repo.ok) throw new Error('locate')
  return { repo, located: repo.repo }
}

test('定位按目录：两个不同仓库 repoKey 不同；root 是工作树根', async () => {
  const a = realpathSync(makeRepo({ 'a.txt': 'a\n' }))
  const b = realpathSync(makeRepo({ 'b.txt': 'b\n' }))
  const backend = backendOf(tempDir('f012-'))
  const la = (await tree(backend, a)).located
  const lb = (await tree(backend, b)).located
  assert.notEqual(la.repoKey, lb.repoKey)
  assert.deepEqual([la.root, la.workspace, la.workdirRel], [a, a, ''])
  assert.deepEqual([lb.root, lb.workspace], [b, b])
})

test('同仓库两个 worktree：repoKey 相同、root 不同；各拍各的，互不串（F012-DOC-003）', async () => {
  const main = realpathSync(makeRepo({ 'shared.txt': 'base\n' }))
  const wt = join(realpathSync(tempDir('f012-')), 'wt')
  git(main, 'worktree', 'add', '-q', '-b', 'other', wt)
  const backend = backendOf(tempDir('f012-'))
  const m = (await tree(backend, main)).located
  const w = (await tree(backend, wt)).located
  assert.equal(m.repoKey, w.repoKey, '公共 git 目录相同')
  assert.deepEqual([m.root, w.root], [main, wt])

  const mBefore = (await backend.snapshot(m, { label: 'mb' })).tree
  const wBefore = (await backend.snapshot(w, { label: 'wb' })).tree
  writeFileSync(join(main, 'only-main.txt'), 'm\n')
  writeFileSync(join(wt, 'only-wt.txt'), 'w\n')
  const mAfter = (await backend.snapshot(m, { label: 'ma' })).tree
  const wAfter = (await backend.snapshot(w, { label: 'wa' })).tree
  const names = async (repo: typeof m, before: string, after: string) => (await backend.listChanges(repo, before, after)).files.map(f => f.path)
  assert.deepEqual(await names(m, mBefore, mAfter), ['only-main.txt'])
  assert.deepEqual(await names(w, wBefore, wAfter), ['only-wt.txt'])
})

test('同仓库两个子目录：repoKey、root 相同，workdirRel 不同', async () => {
  const main = realpathSync(makeRepo({ 'x/a.txt': 'a\n', 'y/b.txt': 'b\n' }))
  const backend = backendOf(tempDir('f012-'))
  const x = (await tree(backend, join(main, 'x'))).located
  const y = (await tree(backend, join(main, 'y'))).located
  assert.deepEqual([x.repoKey === y.repoKey, x.root, y.root, x.workdirRel, y.workdirRel, x.workspace], [true, main, main, 'x', 'y', join(main, 'x')])
})

test('重启：新后端实例没有缓存，按行里的目录重新定位；非启动目录也读得出（F015 时只认全局目录）', async () => {
  const a = realpathSync(makeRepo({ 'a.txt': 'a\n' }))
  const b = realpathSync(makeRepo({ 'b.txt': 'b\n' }))
  const root = tempDir('f012-')
  const first = backendOf(root)
  const la = (await tree(first, a)).located
  const lb = (await tree(first, b)).located
  const ab = (await first.snapshot(la, { label: 'a0' })).tree
  const bb = (await first.snapshot(lb, { label: 'b0' })).tree
  writeFileSync(join(a, 'new-a.txt'), '1\n')
  writeFileSync(join(b, 'new-b.txt'), '1\n')
  const aa = (await first.snapshot(la, { label: 'a1' })).tree
  const ba = (await first.snapshot(lb, { label: 'b1' })).tree

  const restarted = backendOf(root)
  const refA = { repoKey: la.repoKey, workdirRel: '', workspace: a }
  const refB = { repoKey: lb.repoKey, workdirRel: '', workspace: b }
  assert.deepEqual((await restarted.listChanges(refA, ab, aa)).files.map(f => f.path), ['new-a.txt'])
  assert.deepEqual((await restarted.listChanges(refB, bb, ba)).files.map(f => f.path), ['new-b.txt'])
})

test('行里的 repoKey 与目录现在的仓库对不上（目录被换成别的仓库）：如实报 git_failed，不拿错仓库的数据', async () => {
  const a = realpathSync(makeRepo({ 'a.txt': 'a\n' }))
  const b = realpathSync(makeRepo({ 'b.txt': 'b\n' }))
  const root = tempDir('f012-')
  const first = backendOf(root)
  const la = (await tree(first, a)).located
  const before = (await first.snapshot(la, { label: 'a0' })).tree
  const restarted = backendOf(root)
  await assert.rejects(restarted.listChanges({ repoKey: la.repoKey, workdirRel: '', workspace: b }, before, before), /git_failed|不在仓库/u)
})

test('目录已不存在：定位如实失败，不崩', async () => {
  const backend = backendOf(tempDir('f012-'))
  const out = await backend.locate(join(tempDir('f012-'), 'nope'))
  assert.equal(out.ok, false)
})

/** 真实后端 + 真实派工：两个项目各一个任务，核对快照行与变更清单。 */
async function twoProjects() {
  const a = realpathSync(makeRepo({ 'a.txt': 'a\n' }))
  const wtParent = realpathSync(tempDir('f012-'))
  const wt = join(wtParent, 'wt')
  git(a, 'worktree', 'add', '-q', '-b', 'second', wt)
  const snapshotRoot = tempDir('f012-')
  const backend = backendOf(snapshotRoot)
  const h = await dispatchHarness({ snapshots: deps => new WorkspaceSnapshots({ ...deps, fallbackWorkspace: '/not-used', backend: () => backend }) })
  h.executors.setCapabilities('codex', { resume: true })
  const projects = new ProjectService({ store: h.f.store, now: h.f.now, inDispatchQueue: h.dispatch.lifecycleHost.inQueue })
  const tasks = new TaskService(h.f)
  const p1 = await projects.createProject({ title: '主', path: a, idempotencyKey: 'p1' }) as { project_id: string }
  const p2 = await projects.createProject({ title: 'worktree', path: wt, idempotencyKey: 'p2' }) as { project_id: string }
  return { a, wt, h, tasks, p1, p2, backend, snapshotRoot }
}

async function runOne(c: Awaited<ReturnType<typeof twoProjects>>, projectId: string, key: string, write: () => void): Promise<string> {
  const { room } = await c.tasks.createTask({ goal: 'g', idempotencyKey: key, projectId })
  const sent = await c.h.dispatch.send({ roomId: room.room_id, clientMessageId: `m-${key}`, body: '@codex 干活', mentions: [{ comboRef: CODEX.comboRef }], mode: 'implement', modeSource: 'user' })
  assert.ok(sent.ok, JSON.stringify(sent))
  await c.h.elapse()
  const exec = c.h.f.store.get('executions', executionIdOf(sent.dispatches[0]!.dispatch_id))
  assert.ok(exec, '执行已建立')
  write()
  c.h.executors.writeTurn(exec.executor_session_id, exec.execution_id, 'completed', '好了')
  await c.h.emit(exec.executor_session_id, { kind: 'turn_completed', ...at() })
  await c.h.dispatch.idle()
  return exec.execution_id
}

test('真实派工：同仓库两个 worktree 的项目，快照行带各自 worktree_root，变更清单各是各的；重启后读得出', async () => {
  const c = await twoProjects()
  try {
    const e1 = await runOne(c, c.p1.project_id, 'k1', () => { writeFileSync(join(c.a, 'from-main.txt'), '1\n') })
    const e2 = await runOne(c, c.p2.project_id, 'k2', () => { writeFileSync(join(c.wt, 'from-wt.txt'), '1\n') })
    // 后快照与结算在 WorkspaceSnapshots 自己的队列里异步完成，dispatch.idle() 不等它；不等就读会偶发读到 before_ok、变更清单为空（BUG-20261122003）。
    await c.h.snapshots?.idle()
    const row1 = c.h.f.store.get('workspace_snapshots', e1)
    const row2 = c.h.f.store.get('workspace_snapshots', e2)
    assert.deepEqual([row1?.state, row2?.state], ['ok', 'ok'], '两次派工的后快照都已结算')
    assert.deepEqual([row1?.worktree_root, row2?.worktree_root], [c.a, c.wt])
    assert.equal(row1?.repo_key, row2?.repo_key)

    const restarted = backendOf(c.snapshotRoot)
    const reader = new WorkspaceReader({ store: c.h.f.store, fallbackWorkspace: '/not-used', backend: () => restarted })
    const files = async (executionId: string, taskIdOf: string): Promise<readonly string[]> => {
      const sets = await reader.listChangeSets(taskIdOf)
      assert.ok(Array.isArray(sets), JSON.stringify(sets))
      return (sets as readonly { execution_id: string; files: readonly { path: string }[] }[]).find(s => s.execution_id === executionId)?.files.map(f => f.path) ?? []
    }
    const taskOf = (executionId: string): string => c.h.f.store.get('dispatches', c.h.f.store.get('executions', executionId)?.dispatch_id ?? '')?.task_id ?? ''
    assert.deepEqual(await files(e1, taskOf(e1)), ['from-main.txt'])
    assert.deepEqual(await files(e2, taskOf(e2)), ['from-wt.txt'])
  } finally { await c.h.f.close(); rmSync(c.a, { recursive: true, force: true }) }
})

test('定位结果按目录缓存：两个目录各定位一次，第二次派工不重复定位', async () => {
  const c = await twoProjects()
  let locates: string[] = []
  const orig = c.backend.locate.bind(c.backend)
  c.backend.locate = (workspace, signal) => { locates.push(workspace); return orig(workspace, signal) }
  try {
    await runOne(c, c.p1.project_id, 'k1', () => { mkdirSync(join(c.a, 'd'), { recursive: true }) })
    await runOne(c, c.p2.project_id, 'k2', () => undefined)
    assert.deepEqual(locates, [c.a, c.wt])
    locates = []
    await runOne(c, c.p1.project_id, 'k3', () => undefined)
    assert.deepEqual(locates, [], '已缓存')
  } finally { await c.h.f.close(); rmSync(c.a, { recursive: true, force: true }) }
})
