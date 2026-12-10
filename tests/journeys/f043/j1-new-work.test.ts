/**
 * F043 T901 [TEST] · 旅程 J1 新工作不落启动目录（`US-001`、`AC-001`；`FR-001` / `FR-003` / `DR-001` / `DR-003`）。
 *
 * 从一个 git 仓库目录 R「启动」（全局目录 = R，未设 workspace 配置）：两个无项目任务各派工写同名文件，各落各的草稿目录；
 * 同任务第二位成员在同一目录、看得到第一位写的文件；续派不换会话；R 的 `git status` 始终不变。
 * 草稿端口是真实落盘的（`createScratchPort`，根在临时目录下、不在任何 git 仓库内）。
 *
 * 执行：`node --test tests/journeys/f043/j1-new-work.test.ts`
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { executionIdOf } from '@qiaozhi/orkest-core-domain'

import { createScratchPort } from '../../../packages/core-service/src/scratch-port.ts'
import { CLAUDE, CODEX, f043Journey, taskScratch } from './harness.ts'
import type { F043Journey } from './harness.ts'

const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' } })

interface Ctx { readonly j: F043Journey; readonly repo: string; readonly root: string }

async function withLaunchRepo(run: (c: Ctx) => Promise<void>): Promise<void> {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'f043-j1-')))
  const repo = join(base, 'launch-repo')
  execFileSync('mkdir', ['-p', repo])
  git(repo, 'init', '-q')
  writeFileSync(join(repo, 'README.md'), '启动目录\n')
  git(repo, 'add', '.')
  git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init')
  const root = join(base, 'scratch-root')
  const j = await f043Journey({ scratch: createScratchPort(() => ({ ok: true, path: root })), fallbackWorkspace: repo })
  try { await run({ j, repo, root }) } finally { await j.close(); rmSync(base, { recursive: true, force: true }) }
}

test('J1.1 新任务首次派工：建草稿目录、任务记录与派工 workspace_path 同值、进程在草稿目录，启动仓库不变（US-001 场景 1）', () => withLaunchRepo(async ({ j, repo, root }) => {
  const before = git(repo, 'status', '--porcelain')
  const { task, room } = await j.newTask('写一份笔记')
  assert.equal(task.scratch_path, undefined, '首次派工前不写记录')

  // 交付到达执行器时，作用域记录与派工的 workspace_path 都已落盘（早于 handing_off / start，FR-003）。
  const seenAtStart: { scratch?: string; workspace?: string }[] = []
  const realStart = j.executors.start.bind(j.executors)
  j.executors.start = async req => {
    const mine = j.store.list('dispatches').find(d => executionIdOf(d.dispatch_id) === req.executionId)
    const scratch = j.store.get('tasks', task.task_id)?.scratch_path
    seenAtStart.push({ ...(scratch === undefined ? {} : { scratch }), ...(mine?.workspace_path === undefined ? {} : { workspace: mine.workspace_path }) })
    return realStart(req)
  }

  const d = await j.delivered(room.room_id, 'm-1')
  assert.equal(d.state, 'submitted', `${d.state} ${d.failure_code ?? ''} ${d.failure_detail ?? ''}`)
  const expected = taskScratch(root, task.task_id)
  assert.equal(j.task(task.task_id).scratch_path, expected, '任务记录草稿目录（真实路径）')
  assert.equal(d.workspace_path, expected, '派工记 workspace_path')
  assert.equal(j.cwdOf(d.dispatch_id), expected, '成员进程的工作目录是草稿目录')
  assert.ok(statSync(expected).isDirectory(), '目录已建')
  assert.deepEqual(seenAtStart[0], { scratch: expected, workspace: expected }, '拉起进程之前记录与 workspace_path 都已写下')

  j.memberWrites(d.dispatch_id, 'notes.md', '第一位成员的笔记\n')
  assert.equal(git(repo, 'status', '--porcelain'), before, '启动仓库没有任何新文件')
}))

test('J1.2 同一任务第二位成员同目录、读得到第一位写的文件；续派原成员不换会话（US-001 场景 2，AC-001）', () => withLaunchRepo(async ({ j, repo, root }) => {
  const before = git(repo, 'status', '--porcelain')
  const { task, room } = await j.newTask('两位成员')
  const first = await j.answered(room.room_id, 'm-1', [CODEX.comboRef])
  j.memberWrites(first.dispatch_id, 'draft.md', '实现成员写的草稿\n')

  const second = await j.delivered(room.room_id, 'm-2', [CLAUDE.comboRef])
  const dir = taskScratch(root, task.task_id)
  assert.equal(second.state, 'submitted', `${second.failure_code ?? ''} ${second.failure_detail ?? ''}`)
  assert.equal(second.workspace_path, dir)
  assert.equal(j.cwdOf(second.dispatch_id), dir, '第二位成员的进程也在同一草稿目录')
  assert.equal(j.memberReads(second.dispatch_id, 'draft.md'), '实现成员写的草稿\n', '看得到第一位成员写的文件')

  // 续派原成员：续用原会话（不换新会话），工作目录不变。
  const startsBefore = j.executors.calls.start.length
  const again = await j.delivered(room.room_id, 'm-3', [CODEX.comboRef])
  assert.equal(again.state, 'submitted', `${again.failure_code ?? ''} ${again.failure_detail ?? ''}`)
  assert.equal(j.exec(again.dispatch_id)?.executor_session_id, j.exec(first.dispatch_id)?.executor_session_id, '会话 id 不变')
  assert.equal(j.executors.calls.start.length, startsBefore, '没有新拉起进程')
  assert.equal(j.exec(again.dispatch_id)?.rotated_from_session_id, undefined, '没有换会话')
  assert.equal(again.workspace_path, dir, '续派也写 workspace_path，与记录相等')
  assert.equal(j.task(task.task_id).scratch_path, dir, '记录只写一次、不改写')
  assert.equal(git(repo, 'status', '--porcelain'), before)
}))

test('J1.3 两个无项目任务写同名文件：各落各的草稿目录、互不覆盖，启动仓库不变（US-001 场景 3）', () => withLaunchRepo(async ({ j, repo, root }) => {
  const before = git(repo, 'status', '--porcelain')
  const a = await j.newTask('任务甲')
  const b = await j.newTask('任务乙')
  const [da, db] = [await j.delivered(a.room.room_id, 'a-1'), await j.delivered(b.room.room_id, 'b-1')]
  const dirA = taskScratch(root, a.task.task_id)
  const dirB = taskScratch(root, b.task.task_id)
  assert.notEqual(dirA, dirB)
  assert.deepEqual([da.workspace_path, db.workspace_path], [dirA, dirB])
  assert.deepEqual([j.cwdOf(da.dispatch_id), j.cwdOf(db.dispatch_id)], [dirA, dirB])

  j.memberWrites(da.dispatch_id, 'same.txt', '甲\n')
  j.memberWrites(db.dispatch_id, 'same.txt', '乙\n')
  assert.equal(j.memberReads(da.dispatch_id, 'same.txt'), '甲\n')
  assert.equal(j.memberReads(db.dispatch_id, 'same.txt'), '乙\n')
  assert.ok(j.executors.calls.start.every(c => c.workspace !== repo), '没有一次派工落在启动目录（全局目录）')
  assert.equal(git(repo, 'status', '--porcelain'), before, '启动仓库 git status 不变')
}))
