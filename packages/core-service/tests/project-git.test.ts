/**
 * F042 T010（`FR-006`、`IR-003`、`NFR-003`、`AC-006`）—— 项目面的只读 git 信息：`ProjectGitService` 与它的 Remote。
 *
 * 真实 `LocalSubprocessRuntime` + 库包 + 临时仓库：分支 / 改动 / 单文件 diff（含删除块）、未跟踪文件整文件新增（不起 git）、
 * 仓库根在项目根之上时只含项目根以内、尚无提交、不是仓库、没有 git、5 秒总超时（可控 runner 模拟，一个 signal 贯穿）、
 * 路径先过 F012 文件接口同一白名单再以 `--` 进 git；读取前后 `.git` 不变。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { SnapshotError } from '@qiaozhi/orkest-workspace-snapshot'
import type { GitRunner } from '@qiaozhi/orkest-workspace-snapshot'

import { MAX_PROJECT_GIT_CHANGED, PROJECT_GIT_TIMEOUT_MS, ProjectGitService } from '../src/project-git.ts'
import type { ProjectFileDiffView, ProjectGitStatus } from '../src/project-git.ts'
import { ProjectFiles } from '../src/project-files.ts'
import { ProjectService } from '../src/project-service.ts'
import { SerialQueue } from '../src/queue.ts'
import type { Rejection } from '../src/dispatch-types.ts'
import { fingerprint, makeRepo, makeRunner, put, sh, tempDir } from '../../workspace-snapshot/tests/helpers.ts'
import { coreFixture } from './support/core.ts'
import type { CoreFixture } from './support/core.ts'

interface Ctx {
  readonly f: CoreFixture
  readonly projects: ProjectService
  readonly files: ProjectFiles
  service(opts?: { runner?: () => GitRunner | undefined; timeoutMs?: number }): ProjectGitService
  /** 以 `dir` 为主目录建项目，返回项目与主目录行 id。 */
  project(dir: string): Promise<{ projectId: string; repoId: string }>
}

async function withCtx(run: (c: Ctx) => Promise<void>): Promise<void> {
  const f = await coreFixture()
  const queue = new SerialQueue()
  const projects = new ProjectService({ store: f.store, now: f.now, inDispatchQueue: task => queue.run(task), pathEnv: { wsl: null, home: '/nonexistent-home' } })
  const files = new ProjectFiles({ store: f.store })
  const runner = makeRunner()
  const snapshotRoot = tempDir('f042-git-store')
  const service = (opts: { runner?: () => GitRunner | undefined; timeoutMs?: number } = {}): ProjectGitService =>
    new ProjectGitService({ store: f.store, files, runner: opts.runner ?? (() => runner), snapshotRoot, ...(opts.timeoutMs === undefined ? {} : { timeoutMs: opts.timeoutMs }) })
  let n = 0
  const project = async (dir: string): Promise<{ projectId: string; repoId: string }> => {
    const made = await projects.createProject({ path: dir, idempotencyKey: `k${String(++n)}` })
    if (isRejection(made)) throw new Error(`建项目被拒：${made.code} ${made.message}`)
    return { projectId: made.project_id, repoId: made.primary?.repo_id as string }
  }
  try { await run({ f, projects, files, service, project }) } finally { await f.close() }
}

const isRejection = (v: unknown): v is Rejection => typeof v === 'object' && v !== null && (v as { ok?: unknown }).ok === false
function ok<T>(v: T | Rejection): T {
  if (isRejection(v)) throw new Error(`被拒：${v.code} ${v.message}`)
  return v
}
const code = (v: unknown): string | undefined => (isRejection(v) ? v.code : undefined)
const kinds = (s: ProjectGitStatus): string[] => s.changed.map(c => `${c.kind} ${c.path}`).sort()

test('常量：一次读取总时长上限 5 秒（NFR-003）、改动列表上限 2000 条', () => {
  assert.equal(PROJECT_GIT_TIMEOUT_MS, 5000)
  assert.equal(MAX_PROJECT_GIT_CHANGED, 2000)
})

test('分支与改动：修改 / 删除 / 暂存的新增 / 未跟踪，路径为项目根相对；读前后 .git 不变', () => withCtx(async ({ service, project }) => {
  const root = realpathSync(makeRepo({ 'a.txt': 'a\n', 'src/b.ts': 'b\n', 'gone.md': 'x\n' }))
  put(root, 'a.txt', 'a changed\n')
  rmSync(join(root, 'gone.md'))
  put(root, 'staged.ts', 'new\n')
  sh(root, ['add', '--', 'staged.ts'])
  put(root, 'notes/todo.md', 'todo\n')
  const before = fingerprint(join(root, '.git'))
  const s = ok(await service().status(await project(root)))
  assert.equal(s.branch, 'main')
  assert.equal(s.unborn, false)
  assert.equal(s.repoRootAbove, false)
  assert.deepEqual(kinds(s), ['added staged.ts', 'deleted gone.md', 'modified a.txt', 'untracked notes/todo.md'])
  assert.equal(s.count, 4)
  assert.equal(s.truncated, false)
  assert.deepEqual([...fingerprint(join(root, '.git'))], [...before], '只读：.git 前后一致')
}))

test('仓库根在项目根之上：只返回项目根以内的改动并换成项目根相对路径，计数只算项目根内', () => withCtx(async ({ service, project }) => {
  const h = realpathSync(makeRepo({ 'a/y.txt': 'y\n', 'b/x.txt': 'x\n', 'ab/z.txt': 'z\n' }))
  put(h, 'a/y.txt', 'y changed\n')
  put(h, 'b/x.txt', 'x changed\n')
  put(h, 'ab/z.txt', 'z changed\n')
  put(h, 'top.txt', 'untracked at the repo root\n')
  const s = ok(await service().status(await project(join(h, 'a'))))
  assert.deepEqual(kinds(s), ['modified y.txt'])
  assert.equal(s.count, 1)
  assert.equal(s.repoRootAbove, true)
}))

test('尚无提交：unborn，分支照常，项目根内的文件全按新增', () => withCtx(async ({ service, project }) => {
  const root = realpathSync(tempDir('unborn'))
  sh(root, ['init', '-q', '-b', 'trunk'])
  put(root, 'a.txt', 'a\n')
  put(root, 'b.txt', 'b\n')
  sh(root, ['add', '--', 'a.txt'])
  const s = ok(await service().status(await project(root)))
  assert.equal(s.unborn, true)
  assert.equal(s.branch, 'trunk')
  assert.deepEqual(kinds(s), ['added a.txt', 'added b.txt'])
}))

test('不是仓库 → not_a_repo；本机没有 git（宿主无 subprocess）→ git_unavailable；项目 / 代码仓不存在照 F012 码', () => withCtx(async ({ service, project }) => {
  const plain = realpathSync(tempDir('plain'))
  writeFileSync(join(plain, 'a.txt'), 'a\n')
  const p = await project(plain)
  assert.equal(code(await service().status(p)), 'not_a_repo')
  assert.equal(code(await service().fileDiff({ ...p, path: 'a.txt' })), 'not_a_repo')
  assert.equal(code(await service({ runner: () => undefined }).status(p)), 'git_unavailable')
  assert.equal(code(await service({ runner: () => undefined }).fileDiff({ ...p, path: 'a.txt' })), 'git_unavailable')
  assert.equal(code(await service().status({ projectId: 'prj_none', repoId: p.repoId })), 'project_not_found')
  assert.equal(code(await service().status({ projectId: p.projectId, repoId: 'rep_none' })), 'repo_not_found')
}))

/** 前 `passThrough` 次调用交给真实 runner，之后挂住直到 signal 触发；记下每次调用拿到的 signal。 */
function slowRunner(real: GitRunner, passThrough: number): { runner: GitRunner; signals: (AbortSignal | undefined)[]; calls: string[][] } {
  const signals: (AbortSignal | undefined)[] = []
  const calls: string[][] = []
  return {
    signals, calls,
    runner: {
      run(args, opts) {
        signals.push(opts.signal)
        calls.push([...args])
        if (calls.length <= passThrough) return real.run(args, opts)
        return new Promise((_resolve, reject) => {
          const fire = (): void => { reject(new SnapshotError('timeout', 'git timed out', { cause: opts.signal?.reason })) }
          if (opts.signal?.aborted === true) fire()
          else opts.signal?.addEventListener('abort', fire, { once: true })
        })
      },
    },
  }
}

test('超时：一次读取的全部 git 进程共用一个 signal，到点即 timeout（可控 runner 模拟）', () => withCtx(async ({ service, project }) => {
  const root = realpathSync(makeRepo({ 'a.txt': 'a\n' }))
  put(root, 'a.txt', 'changed\n')
  const p = await project(root)
  const slow = slowRunner(makeRunner(), 3)
  const started = Date.now()
  const r = await service({ runner: () => slow.runner, timeoutMs: 1500 }).status(p)
  assert.equal(code(r), 'timeout')
  assert.ok(Date.now() - started < 4500, '到点即返回，不等挂住的进程')
  assert.ok(slow.calls.length >= 4, '前几条真实执行、之后的挂住')
  assert.ok(slow.signals.every(s => s !== undefined && s === slow.signals[0]), '每条 git 拿到的是同一个 signal')
  const d = slowRunner(makeRunner(), 0)
  assert.equal(code(await service({ runner: () => d.runner, timeoutMs: 100 }).fileDiff({ ...p, path: 'a.txt' })), 'timeout')
}))

test('改动超过 2000 条：changed 截到 2000、count 是真实总数、truncated', () => withCtx(async ({ service, project }) => {
  const root = realpathSync(makeRepo({ 'keep.txt': 'k\n' }))
  mkdirSync(join(root, 'many'))
  for (let i = 0; i < MAX_PROJECT_GIT_CHANGED + 5; i++) writeFileSync(join(root, 'many', `f${String(i).padStart(4, '0')}.txt`), 'x')
  const s = ok(await service().status(await project(root)))
  assert.equal(s.count, MAX_PROJECT_GIT_CHANGED + 5)
  assert.equal(s.changed.length, MAX_PROJECT_GIT_CHANGED)
  assert.equal(s.truncated, true)
}))

const numbered = (n: number, edit: Record<number, string | null> = {}): string =>
  Array.from({ length: n }, (_, i) => (i + 1 in edit ? edit[i + 1] : `line ${String(i + 1)}`)).filter(l => l !== null).join('\n') + '\n'

test('单文件 diff：新增行、修改行着色，纯删除在行间打标记并带被删内容', () => withCtx(async ({ service, project }) => {
  const root = realpathSync(makeRepo({ 'src/a.txt': numbered(10) }))
  // 改第 2 行；删第 5、6 行；第 9 行后插两行
  const lines = numbered(10, { 2: 'line 2 edited', 5: null, 6: null }).split('\n')
  lines.splice(7, 0, 'inserted A', 'inserted B')
  put(root, 'src/a.txt', lines.join('\n'))
  const d: ProjectFileDiffView = ok(await service().fileDiff({ ...await project(root), path: 'src/a.txt' }))
  assert.deepEqual(d.lines, [{ kind: 'mod', line: 2, before: 'line 2' }, { kind: 'add', line: 8 }, { kind: 'add', line: 9 }])
  assert.deepEqual(d.deletions, [{ afterLine: 4, text: 'line 5\nline 6' }])
}))

test('单文件 diff 按行配对（FR-010 返修 6b）：新增两行紧挨着修改一行为 +2 ~1；旧行多出的进删除标记', () => withCtx(async ({ service, project }) => {
  const root = realpathSync(makeRepo({ 'src/b.txt': numbered(8) }))
  // 第 3 行改写并紧接着插两行；第 6–8 行换成一行
  const lines = numbered(8).split('\n')
  lines.splice(2, 1, 'line 3 edited', 'new a', 'new b')
  lines.splice(7, 3, 'six to eight')
  put(root, 'src/b.txt', lines.join('\n'))
  const d: ProjectFileDiffView = ok(await service().fileDiff({ ...await project(root), path: 'src/b.txt' }))
  assert.deepEqual(d.lines, [
    { kind: 'mod', line: 3, before: 'line 3' },
    { kind: 'add', line: 4 },
    { kind: 'add', line: 5 },
    { kind: 'mod', line: 8, before: 'line 6' },
  ])
  assert.deepEqual(d.deletions, [{ afterLine: 8, text: 'line 7\nline 8' }])
}))

test('单文件 diff：仓库根在上级时按仓库根相对路径进 git；没改动的已跟踪文件为空', () => withCtx(async ({ service, project }) => {
  const h = realpathSync(makeRepo({ 'a/y.txt': numbered(3), 'a/same.txt': 'same\n' }))
  put(h, 'a/y.txt', numbered(3, { 3: 'three' }))
  const p = await project(join(h, 'a'))
  assert.deepEqual(ok(await service().fileDiff({ ...p, path: 'y.txt' })).lines, [{ kind: 'mod', line: 3, before: 'line 3' }])
  assert.deepEqual(ok(await service().fileDiff({ ...p, path: 'same.txt' })), { lines: [], deletions: [] })
}))

test('未跟踪文件与尚无提交：整文件按新增，不跑 git diff', () => withCtx(async ({ service, project }) => {
  const root = realpathSync(makeRepo({ 'a.txt': 'a\n' }))
  put(root, 'new.md', 'one\ntwo\nthree\n')
  const rec = slowRunner(makeRunner(), Number.POSITIVE_INFINITY)
  const d = ok(await service({ runner: () => rec.runner }).fileDiff({ ...await project(root), path: 'new.md' }))
  assert.deepEqual(d, { lines: [1, 2, 3].map(line => ({ kind: 'add', line })), deletions: [] })
  assert.ok(!rec.calls.some(args => args.includes('diff')), `不该跑 git diff：${rec.calls.map(a => a.join(' ')).join(' | ')}`)

  const fresh = realpathSync(tempDir('unborn-diff'))
  sh(fresh, ['init', '-q', '-b', 'main'])
  put(fresh, 'x.txt', 'x\ny\n')
  sh(fresh, ['add', '--', 'x.txt'])
  const rec2 = slowRunner(makeRunner(), Number.POSITIVE_INFINITY)
  assert.deepEqual(ok(await service({ runner: () => rec2.runner }).fileDiff({ ...await project(fresh), path: 'x.txt' })).lines, [{ kind: 'add', line: 1 }, { kind: 'add', line: 2 }])
  assert.ok(!rec2.calls.some(args => args.includes('diff')))
}))

test('路径白名单与 F012 文件接口一致：穿越、.git、绝对路径、不存在当场拒且不进 git；- 开头的文件名照常以 -- 进 git', () => withCtx(async ({ service, project }) => {
  const root = realpathSync(makeRepo({ 'a.txt': 'a\n', '--output=pwned.txt': 'orig\n' }))
  put(root, '--output=pwned.txt', 'edited\n')
  const p = await project(root)
  const rec = slowRunner(makeRunner(), Number.POSITIVE_INFINITY)
  const svc = service({ runner: () => rec.runner })
  for (const [path, expected] of [['../x', 'path_outside_root'], ['.git/config', 'path_outside_root'], ['/etc/passwd', 'path_outside_root'], ['nope.txt', 'path_not_found']] as const) {
    assert.equal(code(await svc.fileDiff({ ...p, path })), expected, path)
  }
  assert.equal(rec.calls.length, 0, '白名单不过的路径不起任何 git 进程')
  assert.deepEqual(ok(await svc.fileDiff({ ...p, path: '--output=pwned.txt' })).lines, [{ kind: 'mod', line: 1, before: 'orig' }])
  assert.equal(existsSync(join(root, 'pwned.txt')), false, '- 开头的路径没被当成选项')
  const diffCall = rec.calls.find(args => args.includes('diff')) as string[]
  assert.deepEqual(diffCall.slice(diffCall.indexOf('--')), ['--', '--output=pwned.txt'], '路径放在 -- 之后')
}))

test('二进制文件 → binary；超过预览上限 → too_large', () => withCtx(async ({ service, project }) => {
  const root = realpathSync(makeRepo({ 'b.bin': Buffer.from([0, 1, 2, 3]), 'big.txt': 'x\n' }))
  put(root, 'b.bin', Buffer.from([0, 9, 9, 9]))
  put(root, 'big.txt', 'y'.repeat(1024 * 1024 + 1))
  const p = await project(root)
  assert.equal(code(await service().fileDiff({ ...p, path: 'b.bin' })), 'binary')
  assert.equal(code(await service().fileDiff({ ...p, path: 'big.txt' })), 'too_large')
}))

test('F042-CODE-007：状态输出被截断 → git_unavailable（写明原因，design §4 声明的码）；单文件 diff 被截断仍是 too_large', () => withCtx(async ({ service, project }) => {
  const root = realpathSync(makeRepo({ 'a.txt': 'a\n' }))
  put(root, 'a.txt', 'b\n')
  const p = await project(root)
  const real = makeRunner()
  /** 指定的 git 子命令输出按「超出上限被截断」返回。 */
  const truncating = (sub: string): GitRunner => ({
    run: async (args, opts) => { const r = await real.run(args, opts); return args.includes(sub) ? { ...r, truncated: true } : r },
  })
  const st = await service({ runner: () => truncating('status') }).status(p)
  assert.equal(code(st), 'git_unavailable')
  assert.match(isRejection(st) ? st.message : '', /太多|上限/u, '写明原因')
  assert.equal(code(await service({ runner: () => truncating('diff') }).fileDiff({ ...p, path: 'a.txt' })), 'too_large')
}))
