/**
 * F043 T905 [TEST] · 旅程 J4 草稿根不可用（`AC-004`；`FR-004`、`IR-002`、`UX-002`、`NFR-002`）。
 *
 * 草稿根缺失、不可创建、位于别的 git 工作树内：派工各以 `scratch_unavailable` 显式失败（返回值结算，#13），
 * 失败详情写明原因与路径；不拉起进程、不退回全局目录或启动目录、不建目录、不写记录。
 * 可用时：草稿根与草稿目录权限 0700；成员在草稿目录里 `git init` 之后，新会话与验证派工照常交付（草稿目录自身的 `.git` 不算）。
 * 端口一律真实落盘（`createScratchPort` / `scratchRootOf`）；全局目录是一个真实存在的目录，用来证明「没有退回」。
 *
 * 执行：`node --test tests/journeys/f043/j4-unavailable.test.ts`
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import type { Dispatch } from '@qiaozhi/orkest-core-domain'

import { createScratchPort, scratchRootOf } from '../../../packages/core-service/src/scratch-port.ts'
import type { ScratchRoot } from '../../../packages/core-service/src/scratch-port.ts'
import { CLAUDE, CODEX, f043Journey, roomScratch, taskScratch, ok } from './harness.ts'
import type { F043Journey } from './harness.ts'

const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' }
const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8', env: gitEnv })

interface Ctx { readonly j: F043Journey; readonly base: string; readonly global: string }

async function withRoot(root: (base: string) => ScratchRoot, run: (c: Ctx) => Promise<void>): Promise<void> {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'f043-j4-')))
  const global = join(base, 'global')
  mkdirSync(global)
  const j = await f043Journey({ scratch: createScratchPort(() => root(base)), fallbackWorkspace: global })
  try { await run({ j, base, global }) } finally { await j.close(); rmSync(base, { recursive: true, force: true }) }
}

/** 共同断言：显式失败、不拉起、不退回、不写记录。 */
function assertUnavailable(j: F043Journey, global: string, d: Dispatch, taskId: string, mentions: readonly RegExp[]): void {
  assert.deepEqual([d.state, d.failure_code], ['failed', 'scratch_unavailable'], `${d.state} ${d.failure_code ?? ''} ${d.failure_detail ?? ''}`)
  assert.ok((d.failure_detail ?? '').trim() !== '', '失败详情写明原因')
  for (const m of mentions) assert.match(d.failure_detail ?? '', m)
  assert.equal(j.executors.calls.start.length, 0, '不拉起进程')
  assert.equal(j.executors.calls.continue.length, 0)
  assert.equal(d.workspace_path, undefined, '不写 workspace_path（不退回任何目录）')
  assert.equal(j.task(taskId).scratch_path, undefined, '不写作用域记录')
  assert.deepEqual(readdirSync(global), [], '全局目录未被使用')
}

const literal = (s: string): RegExp => new RegExp(s.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'), 'u')

test('J4.1 草稿根缺失（未配 scratchRoot、宿主也没给 profile 数据目录）：scratch_unavailable，不退回全局 / 启动 / 临时目录', () => withRoot(() => scratchRootOf(undefined, undefined), async ({ j, global }) => {
  const { task, room } = await j.newTask('没有草稿根')
  const d = await j.delivered(room.room_id, 'm-1')
  assertUnavailable(j, global, d, task.task_id, [])
}))

test('J4.2 草稿根不可创建（根路径的上级是普通文件）：scratch_unavailable，详情含路径', () => withRoot(base => {
  const blocker = join(base, 'blocker')
  if (!existsSync(blocker)) writeFileSync(blocker, '我是文件')
  return { ok: true, path: join(blocker, 'scratch') }
}, async ({ j, base, global }) => {
  const { task, room } = await j.newTask('建不出')
  const d = await j.delivered(room.room_id, 'm-1')
  assertUnavailable(j, global, d, task.task_id, [literal(taskScratch(join(base, 'blocker', 'scratch'), task.task_id))])
}))

test('J4.3 草稿根位于别的 git 工作树内：scratch_unavailable，详情写明仓库根与路径；不建目录（FR-004 场景）', () => withRoot(base => ({ ok: true, path: join(base, 'outer-repo', 'sub', 'scratch') }), async ({ j, base, global }) => {
  const repo = join(base, 'outer-repo')
  mkdirSync(repo)
  git(repo, 'init', '-q')
  const { task, room } = await j.newTask('在仓库里')
  const d = await j.delivered(room.room_id, 'm-1')
  assertUnavailable(j, global, d, task.task_id, [literal(repo)])
  assert.match(d.failure_detail ?? '', /git/u, '原因写明「位于 git 仓库」')
  assert.equal(existsSync(join(repo, 'sub')), false, '不在仓库里建任何目录')
  assert.equal(git(repo, 'status', '--porcelain'), '', '仓库不被改动')
}))

test('J4.4 git 工作树核对覆盖 worktree / 子模块形态（`.git` 是文件）', () => withRoot(base => ({ ok: true, path: join(base, 'wt', 'scratch') }), async ({ j, base, global }) => {
  mkdirSync(join(base, 'wt'))
  writeFileSync(join(base, 'wt', '.git'), 'gitdir: /somewhere/else/.git/worktrees/wt\n')
  const { task, room } = await j.newTask('在 worktree 里')
  const d = await j.delivered(room.room_id, 'm-1')
  assertUnavailable(j, global, d, task.task_id, [literal(join(base, 'wt'))])
}))

test('J4.5 独立会话的草稿根不可用同样显式失败，会话不写记录', () => withRoot(() => scratchRootOf(undefined, undefined), async ({ j, global }) => {
  const started = ok(await j.lifecycle.startRoom({ body: '@codex 写点东西', mentions: [{ comboRef: CODEX.comboRef }], mode: 'implement', clientMessageId: 'c-1', idempotencyKey: 'room-1' }))
  assert.ok(started.send.ok)
  await j.elapse()
  const d = j.reload(started.send.dispatches[0]!.dispatch_id)
  assert.deepEqual([d.state, d.failure_code], ['failed', 'scratch_unavailable'])
  assert.equal(j.executors.calls.start.length, 0)
  assert.equal(d.workspace_path, undefined)
  assert.equal(j.room(started.room.room_id).scratch_path, undefined)
  assert.deepEqual(readdirSync(global), [])
}))

test('J4.6 可用时：草稿根与草稿目录 0700（NFR-002）；独立会话目录同样 0700', () => withRoot(base => ({ ok: true, path: join(base, 'fresh-root', 'scratch') }), async ({ j, base }) => {
  const root = join(base, 'fresh-root', 'scratch')
  const { task, room } = await j.newTask('权限')
  const d = await j.delivered(room.room_id, 'm-1')
  assert.equal(d.state, 'submitted', `${d.failure_code ?? ''} ${d.failure_detail ?? ''}`)
  const dir = taskScratch(root, task.task_id)
  assert.equal(statSync(dir).mode & 0o777, 0o700, '草稿目录 0700')
  assert.equal(statSync(root).mode & 0o777, 0o700, '草稿根（本次新建）0700')
  const started = ok(await j.lifecycle.startRoom({ body: '@codex 会话', mentions: [{ comboRef: CODEX.comboRef }], mode: 'implement', clientMessageId: 'c-1', idempotencyKey: 'room-1' }))
  assert.ok(started.send.ok)
  await j.elapse()
  assert.equal(statSync(roomScratch(root, started.room.room_id)).mode & 0o777, 0o700)
}))

test('J4.7 成员在草稿目录里 git init 之后：新会话与验证派工照常交付、仍在该目录（草稿目录自身的 .git 不算，F043-DOC-004）', () => withRoot(base => ({ ok: true, path: join(base, 'scratch') }), async ({ j, base }) => {
  const { task, room } = await j.newTask('成员自己建仓')
  const impl = await j.answered(room.room_id, 'm-1', [CODEX.comboRef])
  const dir = taskScratch(join(base, 'scratch'), task.task_id)
  assert.equal(impl.workspace_path, dir)
  git(dir, 'init', '-q')
  j.memberWrites(impl.dispatch_id, 'feature.ts', 'export const x = 1\n')

  const fresh = await j.delivered(room.room_id, 'm-2', [CLAUDE.comboRef])
  assert.equal(fresh.state, 'submitted', `新会话：${fresh.failure_code ?? ''} ${fresh.failure_detail ?? ''}`)
  assert.equal(fresh.workspace_path, dir)
  assert.equal(j.cwdOf(fresh.dispatch_id), dir)
  await j.answer(fresh.dispatch_id)

  const verify = await j.delivered(room.room_id, 'm-3', [CLAUDE.comboRef], 'verify', { subjectDispatchId: impl.dispatch_id, ...(impl.behavior_combo_instance_id === undefined ? {} : { comboInstanceId: impl.behavior_combo_instance_id }) })
  assert.equal(verify.state, 'submitted', `验证派工：${verify.failure_code ?? ''} ${verify.failure_detail ?? ''}`)
  assert.equal(verify.workspace_path, dir)
  assert.equal(j.memberReads(verify.dispatch_id, 'feature.ts'), 'export const x = 1\n')
}))
