/**
 * F015 T005 —— git 调用的统一约束（design §4「git 调用的统一约束」、§7；静默失效清单新增候选第 1 条）。
 *
 * 锁的是**命令构造的结构**：环境 = 调用方 env 之上最后合并固定项（`GIT_CONFIG_COUNT=0` 等五项 + 对象目录 / 临时 index），
 * 调用方顶不掉；三项命令级覆盖（`core.splitIndex=false`、`core.fsmonitor=false`、每个 filter 驱动的 clean / process
 * 置空 + required=false）出现在每条命令的子命令之前；任何带路径的调用路径一律在 `--` 之后。
 * 另有执行器语义（取消 / 超时 / 输出上限 / 流式落盘 / 环境里遗留的 GIT_DIR 不生效）、仓库定位与路径规范化。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  buildGitCommand, CORE_OVERRIDES, GIT_FIXED_ENV, locateRepo, normalizeRelPath, parseFilterDrivers,
  SnapshotError, subprocessGitRunner, takeSnapshot,
} from '../src/index.ts'
import type { GitRunner, GitRunResult, SubprocessLike } from '../src/index.ts'
import { makeRepo, makeRunner, makeStore, put, sh, tempDir } from './helpers.ts'

const SRC_ROOT = join(dirname(dirname(fileURLToPath(import.meta.url))), 'src')

interface Call { readonly args: readonly string[]; readonly env: Readonly<Record<string, string>>; readonly cwd: string }

/** 包一层真实 runner，记下每条命令的 argv 与 env。 */
function recording(inner: GitRunner): { runner: GitRunner; calls: Call[] } {
  const calls: Call[] = []
  return {
    calls,
    runner: {
      run(args, opts) {
        calls.push({ args: [...args], env: { ...opts.env }, cwd: opts.cwd })
        return inner.run(args, opts)
      },
    },
  }
}

/** 子命令（命令级 `-c` 之后的第一个实参）。 */
function subcommandOf(args: readonly string[]): string {
  let i = 0
  while (args[i] === '-c') i += 2
  return args[i] ?? ''
}

test('buildGitCommand：命令级覆盖（含 core.hooksPath=/dev/null）在子命令之前，路径只出现在 `--` 之后', () => {
  const cmd = buildGitCommand({ args: ['add', '-A'], paths: ['-n', ':(top)x'], drivers: ['lfs', 'my.drv'] })
  assert.deepEqual(cmd.args.slice(0, CORE_OVERRIDES.length), [...CORE_OVERRIDES])
  assert.deepEqual([...CORE_OVERRIDES], ['-c', 'core.splitIndex=false', '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null'])
  for (const d of ['lfs', 'my.drv']) {
    for (const kv of [`filter.${d}.clean=`, `filter.${d}.process=`, `filter.${d}.required=false`]) {
      const at = cmd.args.indexOf(kv)
      assert.ok(at > 0 && cmd.args[at - 1] === '-c', `缺少 -c ${kv}`)
      assert.ok(at < cmd.args.indexOf('add'), `${kv} 必须在子命令之前`)
    }
  }
  const dash = cmd.args.indexOf('--')
  assert.ok(dash > cmd.args.indexOf('add'))
  assert.deepEqual(cmd.args.slice(dash + 1), ['-n', ':(top)x'])
  assert.equal(cmd.args.indexOf('-n'), dash + 1, '路径不得出现在 `--` 之前')
  assert.deepEqual(buildGitCommand({ args: ['write-tree'] }).args.includes('--'), false, '不带路径时不加 `--`')
})

test('buildGitCommand：固定环境最后合并，调用方 env 顶不掉，也带不进对象目录 / index / GIT_DIR', () => {
  const cmd = buildGitCommand({
    args: ['status'],
    env: {
      FOO: 'bar', GIT_CONFIG_COUNT: '3', GIT_TERMINAL_PROMPT: '1', GIT_OPTIONAL_LOCKS: '1', LC_ALL: 'de_DE', GIT_LITERAL_PATHSPECS: '0',
      GIT_OBJECT_DIRECTORY: '/evil', GIT_ALTERNATE_OBJECT_DIRECTORIES: '/evil', GIT_INDEX_FILE: '/evil', GIT_DIR: '/evil', GIT_WORK_TREE: '/evil',
    },
    fixedEnv: { GIT_OBJECT_DIRECTORY: '/store', GIT_ALTERNATE_OBJECT_DIRECTORIES: '/repo/.git/objects' },
  })
  assert.deepEqual(GIT_FIXED_ENV, { GIT_CONFIG_COUNT: '0', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C', GIT_LITERAL_PATHSPECS: '1' })
  for (const [k, v] of Object.entries(GIT_FIXED_ENV)) assert.equal(cmd.env[k], v, k)
  assert.equal(cmd.env.FOO, 'bar')
  assert.equal(cmd.env.GIT_OBJECT_DIRECTORY, '/store')
  assert.equal(cmd.env.GIT_ALTERNATE_OBJECT_DIRECTORIES, '/repo/.git/objects')
  assert.equal(cmd.env.GIT_INDEX_FILE, undefined)
  assert.equal(cmd.env.GIT_DIR, undefined)
  assert.equal(cmd.env.GIT_WORK_TREE, undefined)
})

test('parseFilterDrivers：从 `config -z --name-only --get-regexp` 取驱动名（含点的驱动名保留原样、去重）', () => {
  assert.deepEqual(parseFilterDrivers('filter.lfs.clean\0filter.lfs.process\0filter.my.drv.clean\0'), ['lfs', 'my.drv'])
  assert.deepEqual(parseFilterDrivers(''), [])
})

test('只有 smudge、required=true 的 filter 驱动也被覆盖：快照照常拍出（CODE-009）', async () => {
  const root = makeRepo({ 'a.txt': 'a\n', '.gitattributes': '*.dat filter=smudgeonly\n' })
  sh(root, ['config', 'filter.smudgeonly.smudge', 'cat'])
  sh(root, ['config', 'filter.smudgeonly.required', 'true'])
  put(root, 'x.dat', 'payload\n')
  const { runner, calls } = recording(makeRunner())
  const located = await locateRepo(runner, root)
  assert.ok(located.ok)
  const store = makeStore()
  const { tree } = await takeSnapshot(runner, located.repo, store, {})
  const add = calls.find(c => subcommandOf(c.args) === 'add')
  assert.ok(add?.args.includes('filter.smudgeonly.required=false'), 'add 缺少 -c filter.smudgeonly.required=false')
  const env = { GIT_OBJECT_DIRECTORY: store.objectsDir, GIT_ALTERNATE_OBJECT_DIRECTORIES: located.repo.objectsDir }
  assert.ok(sh(root, ['ls-tree', '-r', '--name-only', tree], env).split('\n').includes('x.dat'))
  assert.deepEqual(parseFilterDrivers('filter.smudgeonly.required\0filter.lfs.clean\0filter.lfs.required\0'), ['smudgeonly', 'lfs'])
})

test('takeSnapshot 的每条 git 命令都带三项覆盖与固定环境；add 带出已配置的 filter 驱动；临时 index 用完即删', async () => {
  const root = makeRepo({ 'a.txt': 'a\n' })
  sh(root, ['config', 'filter.fake.clean', 'cat'])
  sh(root, ['config', 'filter.proc.process', 'false'])
  put(root, 'b.txt', 'b\n')
  const store = makeStore()
  const { runner, calls } = recording(makeRunner())
  const located = await locateRepo(runner, root)
  assert.ok(located.ok)
  const { tree } = await takeSnapshot(runner, located.repo, store, {})
  assert.match(tree, /^[0-9a-f]{40}$/)
  assert.ok(calls.length >= 3)
  for (const c of calls) {
    assert.deepEqual(c.args.slice(0, CORE_OVERRIDES.length), [...CORE_OVERRIDES], c.args.join(' '))
    for (const [k, v] of Object.entries(GIT_FIXED_ENV)) assert.equal(c.env[k], v, `${k} @ ${c.args.join(' ')}`)
  }
  const add = calls.find(c => subcommandOf(c.args) === 'add')
  assert.ok(add, '快照必须跑 add')
  for (const kv of ['filter.fake.clean=', 'filter.fake.process=', 'filter.fake.required=false', 'filter.proc.clean=', 'filter.proc.process=', 'filter.proc.required=false']) {
    assert.ok(add.args.includes(kv), `add 缺少 -c ${kv}`)
  }
  assert.ok(add.args.includes('--all') && add.args.includes('--ignore-errors'))
  assert.equal(add.cwd, located.repo.root, '整仓快照在仓库根跑 add')
  assert.equal(add.env.GIT_OBJECT_DIRECTORY, store.objectsDir)
  assert.equal(add.env.GIT_ALTERNATE_OBJECT_DIRECTORIES, located.repo.objectsDir)
  const index = add.env.GIT_INDEX_FILE
  assert.ok(index !== undefined && !index.startsWith(located.repo.gitDir), '临时 index 不在仓库 .git 里')
  assert.equal(existsSync(index), false, '临时 index 用完即删')
  assert.ok(existsSync(store.objectsDir), '私有对象目录不存在时由库创建')
})

test('takeSnapshot({ paths })：路径只出现在 `--` 之后', async () => {
  const root = makeRepo({ 'a.txt': 'a\n' })
  put(root, '-n', 'dash\n')
  const { runner, calls } = recording(makeRunner())
  const located = await locateRepo(runner, root)
  assert.ok(located.ok)
  await takeSnapshot(runner, located.repo, makeStore(), { paths: ['-n'] })
  const add = calls.find(c => subcommandOf(c.args) === 'add')
  assert.ok(add)
  const dash = add.args.indexOf('--')
  assert.ok(dash > 0)
  assert.deepEqual(add.args.slice(dash + 1), ['-n'])
})

test('filter 驱动名含 `=` 时无法覆盖：fail closed，不拍快照', async () => {
  const root = makeRepo({ 'a.txt': 'a\n' })
  sh(root, ['config', 'filter.a=b.clean', 'cat'])
  const runner = makeRunner()
  const located = await locateRepo(runner, root)
  assert.ok(located.ok)
  await assert.rejects(takeSnapshot(runner, located.repo, makeStore(), {}), (e: unknown) => e instanceof SnapshotError && e.code === 'git_failed')
})

test('locateRepo：仓库根 / 子目录 / worktree 共用一个 repoKey；非仓库 no_repo；没有 git 时 git_unavailable', async () => {
  const runner = makeRunner()
  const root = makeRepo({ 'sub/dir/a.txt': 'a\n' })
  const top = await locateRepo(runner, root)
  assert.ok(top.ok)
  const gitDir = realpathSync(join(root, '.git'))
  assert.equal(top.repo.root, realpathSync(root))
  assert.equal(top.repo.gitDir, gitDir)
  assert.equal(realpathSync(top.repo.commonDir), gitDir)
  assert.equal(realpathSync(top.repo.objectsDir), join(gitDir, 'objects'))
  assert.equal(top.repo.workdirRel, '')
  assert.equal(top.repo.repoKey, createHash('sha256').update(gitDir).digest('hex').slice(0, 16))

  const sub = await locateRepo(runner, join(root, 'sub', 'dir'))
  assert.ok(sub.ok)
  assert.equal(sub.repo.workdirRel, 'sub/dir')
  assert.equal(sub.repo.root, top.repo.root)

  const wt = join(tempDir('wt'), 'linked')
  sh(root, ['worktree', 'add', '-q', wt])
  const linked = await locateRepo(runner, wt)
  assert.ok(linked.ok)
  assert.equal(linked.repo.repoKey, top.repo.repoKey, 'worktree 与主仓共享对象库，repoKey 相同')
  assert.notEqual(linked.repo.gitDir, top.repo.gitDir)

  const plain = await locateRepo(runner, tempDir('plain'))
  assert.equal(plain.ok, false)
  assert.equal(!plain.ok && plain.reason, 'no_repo')

  const missing = await locateRepo(makeRunner({ gitPath: '/nonexistent/bin/git' }), root)
  assert.equal(!missing.ok && missing.reason, 'git_unavailable')
})

test('locateRepo：git 低于 2.13（无 --absolute-git-dir）按 git_unavailable', async () => {
  const old: GitRunner = {
    async run(args): Promise<GitRunResult> {
      const sub = subcommandOf(args)
      if (sub === 'version') return { exitCode: 0, stdout: new TextEncoder().encode('git version 2.12.5\n'), stderr: '', truncated: false }
      throw new Error(`不该跑到 ${sub}`)
    },
  }
  const r = await locateRepo(old, tmpdir())
  assert.equal(!r.ok && r.reason, 'git_unavailable')
})

test('subprocessGitRunner：环境里遗留的 GIT_DIR / GIT_INDEX_FILE 不生效（被墓碑掉）', async () => {
  const root = makeRepo({ 'a.txt': 'a\n' })
  const saved = { dir: process.env.GIT_DIR, index: process.env.GIT_INDEX_FILE }
  process.env.GIT_DIR = '/nonexistent/.git'
  process.env.GIT_INDEX_FILE = '/nonexistent/index'
  try {
    const r = await locateRepo(makeRunner(), root)
    assert.ok(r.ok, JSON.stringify(r))
    assert.equal(r.repo.root, realpathSync(root))
  } finally {
    if (saved.dir === undefined) delete process.env.GIT_DIR; else process.env.GIT_DIR = saved.dir
    if (saved.index === undefined) delete process.env.GIT_INDEX_FILE; else process.env.GIT_INDEX_FILE = saved.index
  }
})

test('subprocessGitRunner：git 路径解析的记忆化不带首个调用方的 signal——它取消时，共享这次解析的其它调用照常（CODE-020）', async () => {
  let release: ((path: string) => void) | undefined
  const resolveSignals: (AbortSignal | undefined)[] = []
  const spawned: string[][] = []
  // seam 替身：解析像上游一样尊重传进来的 signal（触发即 reject）；spawn 立即以 0 退出
  const fake: SubprocessLike = {
    resolveExecutable(_command, _env, signal) {
      resolveSignals.push(signal)
      return new Promise((resolve, reject) => {
        release = resolve
        signal?.addEventListener('abort', () => reject(signal.reason as Error), { once: true })
      })
    },
    spawn(spec) {
      spawned.push([...spec.argv])
      return { stdout: undefined, collected: {}, done: Promise.resolve({ exitCode: 0 }), terminate() {} }
    },
  }
  const runner = subprocessGitRunner(fake)
  const first = new AbortController()
  const a = runner.run(['version'], { cwd: tmpdir(), signal: first.signal })
  const b = runner.run(['version'], { cwd: tmpdir() })
  await new Promise(resolve => setImmediate(resolve))
  first.abort()
  await assert.rejects(a, (e: unknown) => e instanceof SnapshotError && e.code === 'aborted', '取消的调用方不等解析完成即以 aborted 结束')
  assert.ok(release !== undefined)
  release('/opt/git/bin/git')
  const rb = await b
  assert.equal(rb.exitCode, 0, '共享解析的另一调用不受首个调用方取消的影响')
  assert.deepEqual(spawned, [['/opt/git/bin/git', 'version']])
  assert.equal(resolveSignals.length, 1, '解析只做一次')
})

test('subprocessGitRunner：取消抛 aborted、超时信号抛 timeout、输出超上限截断、stdoutFile 流式落盘', async () => {
  const runner = makeRunner()
  const root = makeRepo({ 'a.txt': 'a\n'.repeat(1000) })
  const pre = new AbortController()
  pre.abort()
  await assert.rejects(runner.run(['version'], { cwd: root, signal: pre.signal }), (e: unknown) => e instanceof SnapshotError && e.code === 'aborted')
  const timedOut = AbortSignal.abort(new DOMException('deadline', 'TimeoutError'))
  await assert.rejects(runner.run(['version'], { cwd: root, signal: timedOut }), (e: unknown) => e instanceof SnapshotError && e.code === 'timeout')
  // 运行中取消：用 `sleep` 冒充 git，确认 signal 真的传到子进程（不等它自己结束）
  const sleeper = makeRunner({ gitPath: '/bin/sleep' })
  const live = new AbortController()
  const started = Date.now()
  setTimeout(() => live.abort(), 100)
  await assert.rejects(sleeper.run(['30'], { cwd: root, signal: live.signal }), (e: unknown) => e instanceof SnapshotError && e.code === 'aborted')
  assert.ok(Date.now() - started < 10_000, '取消须终止子进程')
  const blob = sh(root, ['rev-parse', 'HEAD:a.txt']).trim()
  const capped = await runner.run(['cat-file', 'blob', blob], { cwd: root, maxStdoutBytes: 100 })
  assert.equal(capped.truncated, true)
  assert.ok(capped.stdout.byteLength <= 100)
  const full = await runner.run(['cat-file', 'blob', blob], { cwd: root })
  assert.equal(full.truncated, false)
  assert.equal(full.exitCode, 0)
  assert.equal(full.stdout.byteLength, 2000)
  const out = join(tempDir('out'), 'blob.out')
  const streamed = await runner.run(['cat-file', 'blob', blob], { cwd: root, stdoutFile: out })
  assert.equal(streamed.exitCode, 0)
  assert.equal(streamed.stdout.byteLength, 0, '落盘模式不在内存里缓冲')
  assert.equal(statSync(out).size, 2000)
  assert.equal(readFileSync(out, 'utf8'), 'a\n'.repeat(1000))
})

test('normalizeRelPath：拒空、NUL、绝对路径、逃出根；POSIX 规范化', () => {
  for (const bad of ['', '.', './', 'a\0b', '/etc/passwd', '\\\\server\\x', 'C:\\x', 'C:/x', '..', '../x', 'a/../../x', 'a/..']) {
    assert.deepEqual(normalizeRelPath(bad), { ok: false, reason: 'invalid_path' }, JSON.stringify(bad))
  }
  assert.deepEqual(normalizeRelPath('./a//b/'), { ok: true, path: 'a/b' })
  assert.deepEqual(normalizeRelPath('a/./b'), { ok: true, path: 'a/b' })
  assert.deepEqual(normalizeRelPath('a/b/../c'), { ok: true, path: 'a/c' })
  assert.deepEqual(normalizeRelPath('-n'), { ok: true, path: '-n' })
  assert.deepEqual(normalizeRelPath(':(top)x'), { ok: true, path: ':(top)x' })
})

test('结构：src 不导入 node:child_process（静默失效 #1），也不写 incomplete 字面量（core-domain 的 context-provenance 门禁）', () => {
  const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(d => d.isDirectory() ? walk(join(dir, d.name)) : [join(dir, d.name)])
  const files = walk(SRC_ROOT).filter(f => f.endsWith('.ts'))
  assert.ok(files.length > 0)
  for (const f of files) {
    const text = readFileSync(f, 'utf8')
    assert.doesNotMatch(text, /child_process/, f)
    assert.doesNotMatch(text, /'incomplete'/, f)
  }
})
