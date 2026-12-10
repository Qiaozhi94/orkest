/**
 * F015 T005 / NFR-003 / AC-001 —— 快照不写用户仓库（静默失效清单新增候选第 1 条的可执行防护）。
 *
 * 三种夹具：默认配置、`core.splitIndex=true`（会往 `$GIT_DIR` 写 `sharedindex.*`）、配置了会写 `.git` 的假
 * clean / process 过滤器（git-lfs 同类）。断言按 DQ-002 §4 第 1 条：比 `.git` 的**文件集合 + 内容 sha256**，不比 mtime
 * （stat 变脏时 git 经 alternates 刷新对象 mtime，内容不变、无开关可关）。每种夹具另带一个**对照**：同一配方去掉
 * 命令级覆盖直接跑，`.git` 确实被写——证明夹具有效，断言不是空转。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, cpSync, copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, statSync, utimesSync } from 'node:fs'
import { join } from 'node:path'

import { CORE_OVERRIDES, locateRepo, restorePreview, statusOf, takeSnapshot, worktreeDiff } from '../src/index.ts'
import type { RepoInfo } from '../src/index.ts'
import { fingerprint, makeRepo, makeRunner, makeStore, put, sh, tempDir } from './helpers.ts'

/** 两份指纹的差异（新增 / 删除 / 内容变化），空即逐字节一致。 */
function diffPrints(a: Map<string, string>, b: Map<string, string>): string[] {
  const out: string[] = []
  for (const [k, v] of a) { if (!b.has(k)) out.push(`- ${k}`); else if (b.get(k) !== v) out.push(`~ ${k}`) }
  for (const k of b.keys()) if (!a.has(k)) out.push(`+ ${k}`)
  return out
}

/**
 * 对照组：上游配方原样（临时 index + 私有对象目录 + alternates），缺省**不加**命令级覆盖；`overrides` 给出时放在子命令之前
 * （用来证明「去掉某一项覆盖」时夹具确实生效）。`seedTree` 给出时走恢复预览的种子路径：`read-tree` 写临时 index。
 */
function bareRecipe(root: string, overrides: readonly string[] = [], seedTree?: string): void {
  const scratch = tempDir('control')
  const index = join(scratch, 'index')
  if (seedTree === undefined) copyFileSync(join(root, '.git', 'index'), index)
  mkdirSync(join(scratch, 'objects'))
  const env = {
    ...process.env, GIT_CONFIG_COUNT: '0', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C',
    GIT_INDEX_FILE: index, GIT_OBJECT_DIRECTORY: join(scratch, 'objects'), GIT_ALTERNATE_OBJECT_DIRECTORIES: join(root, '.git', 'objects'),
  }
  if (seedTree !== undefined) spawnSync('git', [...overrides, 'read-tree', seedTree], { cwd: root, env })
  spawnSync('git', [...overrides, 'add', '--all', '--ignore-errors'], { cwd: root, env })
  spawnSync('git', [...overrides, 'write-tree'], { cwd: root, env })
  rmSync(scratch, { recursive: true, force: true })
}

/** 修复 CODE-001 之前的命令级覆盖（没有 `core.hooksPath`）：对照组用它证明 hook 夹具有效。 */
const OVERRIDES_WITHOUT_HOOKS_PATH = ['-c', 'core.splitIndex=false', '-c', 'core.fsmonitor=false'] as const

/** 写 index / 动 ref / 检出时 git 会调用的 hook：运行即在 `.git/` 下留标记（hook 的 cwd 是工作树根）。 */
const HOOKS = ['post-index-change', 'reference-transaction', 'post-checkout'] as const

function installHooks(dir: string): void {
  mkdirSync(dir, { recursive: true })
  for (const name of HOOKS) {
    put(dir, name, `#!/bin/sh\ntouch ".git/HOOK-RAN-${name}"\nexit 0\n`)
    chmodSync(join(dir, name), 0o755)
  }
}

function hookMarkers(root: string): string[] {
  return HOOKS.filter(name => existsSync(join(root, '.git', `HOOK-RAN-${name}`)))
}

/** 用户工作区的一组未提交改动：改已跟踪文件、加未跟踪文件。 */
function dirty(root: string): void {
  put(root, 'tracked.txt', 'tracked, edited by the user\n')
  put(root, 'notes/untracked.md', '# draft\n')
  put(root, 'data.dat', 'payload for the clean filter\n')
  put(root, 'blob.bin', 'payload for the process filter\n')
}

async function snapshotTwiceUnchanged(root: string): Promise<{ repo: RepoInfo; diff: string[]; first: string; second: string }> {
  const runner = makeRunner()
  const located = await locateRepo(runner, root)
  assert.ok(located.ok)
  const store = makeStore()
  const before = fingerprint(join(root, '.git'))
  const first = (await takeSnapshot(runner, located.repo, store, {})).tree
  const second = (await takeSnapshot(runner, located.repo, store, {})).tree
  return { repo: located.repo, diff: diffPrints(before, fingerprint(join(root, '.git'))), first, second }
}

const FILES = { 'tracked.txt': 'tracked\n', 'keep/readme.md': 'keep\n' }

test('默认配置：快照前后 .git（含 index）文件集合与内容一致', async () => {
  const root = makeRepo(FILES)
  dirty(root)
  const r = await snapshotTwiceUnchanged(root)
  assert.deepEqual(r.diff, [])
  assert.equal(r.first, r.second, '工作区未变，两次快照树相同')
})

test('core.splitIndex=true：不往 $GIT_DIR 写 sharedindex.*（对照组会写）', async () => {
  const root = makeRepo(FILES)
  sh(root, ['config', 'core.splitIndex', 'true'])
  sh(root, ['update-index', '--split-index'])
  dirty(root)
  const control = join(tempDir('copy'), 'repo')
  cpSync(root, control, { recursive: true })
  const controlBefore = fingerprint(join(control, '.git'))
  bareRecipe(control)
  assert.ok(diffPrints(controlBefore, fingerprint(join(control, '.git'))).some(d => d.startsWith('+ sharedindex.')), '对照：不加覆盖时会新增 sharedindex.*')

  const r = await snapshotTwiceUnchanged(root)
  assert.deepEqual(r.diff, [])
})

/** 把 `core.fsmonitor` 配成一个 hook 脚本（git ≥ 2.36 中非布尔值即 hook 路径）：被调用即在该仓库 `.git/` 下留标记。 */
function installFsmonitorHook(root: string): string {
  const marker = join(root, '.git', 'FSMONITOR-RAN')
  const dir = tempDir('fsmonitor')
  const hook = join(dir, 'fsmonitor-hook')
  put(dir, 'fsmonitor-hook', `#!/bin/sh\ntouch "${marker}"\nexit 1\n`)
  chmodSync(hook, 0o755)
  sh(root, ['config', 'core.fsmonitor', hook])
  return marker
}

test('core.fsmonitor 配成 hook：快照不调用它、不写 .git（对照组会调用）', async () => {
  const root = makeRepo(FILES)
  dirty(root)
  const control = join(tempDir('copy'), 'repo')
  cpSync(root, control, { recursive: true })
  const controlMarker = installFsmonitorHook(control)
  // 对照：同一配方、只差 `core.fsmonitor=false`
  bareRecipe(control, ['-c', 'core.splitIndex=false', '-c', 'core.hooksPath=/dev/null'])
  assert.ok(existsSync(controlMarker), '对照：不加覆盖时 fsmonitor hook 被调用')

  const marker = installFsmonitorHook(root)
  const r = await snapshotTwiceUnchanged(root)
  assert.equal(existsSync(marker), false, '快照调用了 fsmonitor hook')
  assert.deepEqual(r.diff, [])
})

test('假 clean / process 过滤器：快照不运行它们、不写 .git（对照组会写）', async () => {
  const root = makeRepo({ ...FILES, '.gitattributes': '*.dat filter=fakeclean\n*.bin filter=fakeproc\n' })
  const gitDir = join(root, '.git')
  sh(root, ['config', 'filter.fakeclean.clean', `tee ${join(gitDir, 'fake-lfs-objects')}`])
  sh(root, ['config', 'filter.fakeclean.required', 'true'])
  sh(root, ['config', 'filter.fakeproc.process', `sh -c 'touch ${join(gitDir, 'fake-process-ran')}; exit 1'`])
  dirty(root)
  // 对照组（两份副本）：process 过滤器握手失败会让 add 整体中止，所以 clean 与 process 各用一份副本单独验证
  for (const [marker, unset] of [['fake-lfs-objects', 'filter.fakeproc.process'], ['fake-process-ran', 'filter.fakeclean.clean']] as const) {
    const control = join(tempDir('copy'), 'repo')
    cpSync(root, control, { recursive: true })
    // 过滤器命令写的是原仓库 .git 的绝对路径：改写成副本自己的
    sh(control, ['config', 'filter.fakeclean.clean', `tee ${join(control, '.git', 'fake-lfs-objects')}`])
    sh(control, ['config', 'filter.fakeproc.process', `sh -c 'touch ${join(control, '.git', 'fake-process-ran')}; exit 1'`])
    sh(control, ['config', '--unset', unset])
    const controlBefore = fingerprint(join(control, '.git'))
    bareRecipe(control)
    const controlDiff = diffPrints(controlBefore, fingerprint(join(control, '.git')))
    assert.ok(controlDiff.includes(`+ ${marker}`), `对照：不加覆盖时过滤器写了 .git/${marker}（${controlDiff.join(', ')}）`)
  }

  const r = await snapshotTwiceUnchanged(root)
  assert.deepEqual(r.diff, [])
  assert.equal(existsSync(join(gitDir, 'fake-lfs-objects')), false)
  assert.equal(existsSync(join(gitDir, 'fake-process-ran')), false)
})

test('仓库 hook（.git/hooks 与仓库配置的 core.hooksPath）：快照与恢复预览都不运行它们（对照组会运行）', async () => {
  for (const variant of ['.git/hooks', 'core.hooksPath'] as const) {
    const root = makeRepo(FILES)
    if (variant === '.git/hooks') installHooks(join(root, '.git', 'hooks'))
    else {
      const hooksDir = join(tempDir('hooks'), 'hooks')
      installHooks(hooksDir)
      sh(root, ['config', 'core.hooksPath', hooksDir])
    }
    dirty(root)
    const head = sh(root, ['rev-parse', 'HEAD^{tree}']).trim()
    // 对照组：同一配方、只差 `core.hooksPath` 覆盖——整仓 add 与恢复预览的 read-tree 种子路径都会运行 post-index-change
    for (const seed of [undefined, head]) {
      const control = join(tempDir('copy'), 'repo')
      cpSync(root, control, { recursive: true })
      bareRecipe(control, OVERRIDES_WITHOUT_HOOKS_PATH, seed)
      assert.ok(hookMarkers(control).includes('post-index-change'), `对照（${variant}，${seed === undefined ? 'add' : 'read-tree'}）：不加覆盖时 hook 运行了`)
    }

    const runner = makeRunner()
    const located = await locateRepo(runner, root)
    assert.ok(located.ok)
    const store = makeStore()
    const before = fingerprint(join(root, '.git'))
    const first = (await takeSnapshot(runner, located.repo, store, {})).tree
    put(root, 'tracked.txt', 'edited again\n')
    const second = (await takeSnapshot(runner, located.repo, store, {})).tree
    const preview = await restorePreview(runner, located.repo, store, first, second, ['tracked.txt', 'notes/untracked.md'])
    assert.equal(preview.length, 2)
    assert.deepEqual(hookMarkers(root), [], `${variant}：快照 / 恢复预览运行了 hook`)
    assert.deepEqual(diffPrints(before, fingerprint(join(root, '.git'))), [], variant)
  }
})

// ── F042 T009（`FR-006` / `NFR-004`、`AC-006`）：只读的 `statusOf` / `worktreeDiff` 同样不写用户仓库、不写对象 ──────────

/** 目录下全部文件的字节数之和（不存在为 0）。 */
function bytesOf(dir: string): number {
  if (!existsSync(dir)) return 0
  let total = 0
  for (const d of readdirSync(dir, { withFileTypes: true, recursive: true })) if (d.isFile()) total += statSync(join(d.parentPath, d.name)).size
  return total
}

/** 两个只读函数各跑一次（同一私有对象目录），返回 `.git` 差异与私有对象目录前后字节数。 */
async function readOnlyTwice(root: string, diffPath = 'tracked.txt') {
  const runner = makeRunner()
  const located = await locateRepo(runner, root)
  assert.ok(located.ok)
  const store = makeStore()
  mkdirSync(store.objectsDir, { recursive: true })
  const before = fingerprint(join(root, '.git'))
  const bytesBefore = bytesOf(store.objectsDir)
  const status = await statusOf(runner, located.repo, store, { pathspec: '' })
  const diff = await worktreeDiff(runner, located.repo, store, { path: diffPath })
  await statusOf(runner, located.repo, store, { pathspec: '' })
  return { status, diff, gitDiff: diffPrints(before, fingerprint(join(root, '.git'))), bytes: [bytesBefore, bytesOf(store.objectsDir)] }
}

/**
 * 只读对照组：与 `statusOf` / `worktreeDiff` 同一配方（临时 index 连 mtime 复制自仓库 index、私有对象目录 + alternates、
 * 固定环境、`CORE_OVERRIDES`），**只差不传 filter 驱动覆盖**——证明夹具里的 clean 过滤器确实会被这两条命令运行。
 */
function bareReadOnly(root: string, args: readonly string[], paths: readonly string[]): void {
  const scratch = tempDir('ro-control')
  const index = join(scratch, 'index')
  const source = join(root, '.git', 'index')
  copyFileSync(source, index)
  const st = statSync(source)
  utimesSync(index, st.atime, st.mtime)
  mkdirSync(join(scratch, 'objects'))
  const env = {
    ...process.env, GIT_CONFIG_COUNT: '0', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C', GIT_LITERAL_PATHSPECS: '1',
    GIT_INDEX_FILE: index, GIT_OBJECT_DIRECTORY: join(scratch, 'objects'), GIT_ALTERNATE_OBJECT_DIRECTORIES: join(root, '.git', 'objects'),
  }
  spawnSync('git', [...CORE_OVERRIDES, ...args, '--', ...paths], { cwd: root, env })
  rmSync(scratch, { recursive: true, force: true })
}

test('只读读取·默认配置：statusOf / worktreeDiff 前后 .git 一致、私有对象目录不增长；结果正确', async () => {
  const root = makeRepo(FILES)
  dirty(root)
  const r = await readOnlyTwice(root)
  assert.deepEqual(r.gitDiff, [])
  assert.equal(r.bytes[1], r.bytes[0], '私有对象目录字节数不变（NFR-004）')
  assert.deepEqual(r.status.entries.map(e => `${e.kind} ${e.path}`).sort(), ['modified tracked.txt', 'untracked blob.bin', 'untracked data.dat', 'untracked notes/untracked.md'])
  assert.equal(r.status.branch, 'main')
  assert.equal(r.status.unborn, false)
  assert.equal(r.diff.kind, 'text')
})

test('只读读取·core.splitIndex=true：不往 $GIT_DIR 写 sharedindex.*', async () => {
  const root = makeRepo(FILES)
  sh(root, ['config', 'core.splitIndex', 'true'])
  sh(root, ['update-index', '--split-index'])
  dirty(root)
  const r = await readOnlyTwice(root)
  assert.deepEqual(r.gitDiff, [])
  assert.equal(r.bytes[1], r.bytes[0])
  assert.ok(r.status.entries.some(e => e.path === 'tracked.txt' && e.kind === 'modified'))
})

test('只读读取·core.fsmonitor 配成 hook：不调用它、不写 .git', async () => {
  const root = makeRepo(FILES)
  dirty(root)
  const marker = installFsmonitorHook(root)
  const r = await readOnlyTwice(root)
  assert.equal(existsSync(marker), false, '只读读取调用了 fsmonitor hook')
  assert.deepEqual(r.gitDiff, [])
  assert.equal(r.bytes[1], r.bytes[0])
})

test('只读读取·仓库 hook（.git/hooks 与 core.hooksPath，含 assume-unchanged 触发的临时 index 写）：都不运行', async () => {
  for (const variant of ['.git/hooks', 'core.hooksPath'] as const) {
    const root = makeRepo(FILES)
    // 夹具自己写用户 index 要在装 hook 之前（否则夹具这一步就留下标记）
    sh(root, ['update-index', '--assume-unchanged', '--', 'keep/readme.md'])
    if (variant === '.git/hooks') installHooks(join(root, '.git', 'hooks'))
    else {
      const hooksDir = join(tempDir('hooks'), 'hooks')
      installHooks(hooksDir)
      sh(root, ['config', 'core.hooksPath', hooksDir])
    }
    dirty(root)
    put(root, 'keep/readme.md', 'kept, but edited\n')
    const r = await readOnlyTwice(root)
    assert.deepEqual(hookMarkers(root), [], `${variant}：只读读取运行了 hook`)
    assert.deepEqual(r.gitDiff, [], variant)
    assert.ok(r.status.entries.some(e => e.path === 'keep/readme.md' && e.kind === 'modified'), `${variant}：assume-unchanged 的改动也看得见`)
  }
})

/** 带假 clean / process 过滤器的仓库：`data.dat` 已跟踪（提交时还没有过滤器），之后按**同字节数**改写，git 只能重新哈希才知道变没变。 */
function filteredRepo(): { root: string; gitDir: string } {
  const root = makeRepo({ ...FILES, 'data.dat': 'payload for the clean filter\n', '.gitattributes': '*.dat filter=fakeclean\n*.bin filter=fakeproc\n' })
  const gitDir = join(root, '.git')
  sh(root, ['config', 'filter.fakeclean.clean', `tee ${join(gitDir, 'fake-lfs-objects')}`])
  sh(root, ['config', 'filter.fakeclean.required', 'true'])
  sh(root, ['config', 'filter.fakeproc.process', `sh -c 'touch ${join(gitDir, 'fake-process-ran')}; exit 1'`])
  put(root, 'data.dat', 'PAYLOAD FOR THE CLEAN FILTER\n')
  const past = new Date(Date.now() - 60_000)
  utimesSync(join(root, 'data.dat'), past, past)
  put(root, 'blob.bin', 'payload for the process filter\n')
  return { root, gitDir }
}

test('只读读取·假 clean / process 过滤器：statusOf 不运行它们（对照组：同字节数改写，不传驱动覆盖即运行）', async () => {
  const control = filteredRepo()
  bareReadOnly(control.root, ['status', '--porcelain=v2', '-z', '--untracked-files=all', '--no-renames'], ['.'])
  assert.ok(existsSync(join(control.gitDir, 'fake-lfs-objects')), '对照：不传驱动覆盖时 git status 对同字节数改写的已跟踪文件跑了 clean 过滤器')

  const { root, gitDir } = filteredRepo()
  const runner = makeRunner()
  const located = await locateRepo(runner, root)
  assert.ok(located.ok)
  const store = makeStore()
  mkdirSync(store.objectsDir, { recursive: true })
  const before = fingerprint(gitDir)
  const status = await statusOf(runner, located.repo, store, { pathspec: '' })
  assert.equal(existsSync(join(gitDir, 'fake-lfs-objects')), false, 'statusOf 运行了 clean 过滤器')
  assert.equal(existsSync(join(gitDir, 'fake-process-ran')), false, 'statusOf 运行了 process 过滤器')
  assert.deepEqual(diffPrints(before, fingerprint(gitDir)), [])
  assert.equal(bytesOf(store.objectsDir), 0)
  assert.ok(status.entries.some(e => e.path === 'data.dat' && e.kind === 'modified'), '同字节数改写照样识别为改动')
})

test('只读读取·假 clean 过滤器：worktreeDiff 不运行它（对照组：有改动的已跟踪文件，不传驱动覆盖即运行）', async () => {
  const control = filteredRepo()
  bareReadOnly(control.root, ['diff', 'HEAD', '--no-ext-diff', '--no-textconv', '--unified=0'], ['data.dat'])
  assert.ok(existsSync(join(control.gitDir, 'fake-lfs-objects')), '对照：不传驱动覆盖时 git diff HEAD 对有改动的已跟踪文件跑了 clean 过滤器')

  const { root, gitDir } = filteredRepo()
  const runner = makeRunner()
  const located = await locateRepo(runner, root)
  assert.ok(located.ok)
  const store = makeStore()
  mkdirSync(store.objectsDir, { recursive: true })
  const before = fingerprint(gitDir)
  const diff = await worktreeDiff(runner, located.repo, store, { path: 'data.dat' })
  assert.equal(existsSync(join(gitDir, 'fake-lfs-objects')), false, 'worktreeDiff 运行了 clean 过滤器')
  assert.deepEqual(diffPrints(before, fingerprint(gitDir)), [])
  assert.equal(bytesOf(store.objectsDir), 0)
  assert.equal(diff.kind, 'text')
  assert.ok(diff.kind === 'text' && diff.hunks.length === 1, '有改动即有 hunk')
})

test('用户的未提交改动进快照树，但两次快照之间没有改动时差异为空', async () => {
  const root = makeRepo(FILES)
  dirty(root)
  const runner = makeRunner()
  const located = await locateRepo(runner, root)
  assert.ok(located.ok)
  const store = makeStore()
  const before = (await takeSnapshot(runner, located.repo, store, {})).tree
  const after = (await takeSnapshot(runner, located.repo, store, {})).tree
  const env = { GIT_OBJECT_DIRECTORY: store.objectsDir, GIT_ALTERNATE_OBJECT_DIRECTORIES: located.repo.objectsDir }
  const listed = sh(root, ['ls-tree', '-r', '--name-only', before], env).split('\n')
  for (const p of ['tracked.txt', 'notes/untracked.md', 'data.dat', 'blob.bin']) assert.ok(listed.includes(p), `快照树缺 ${p}`)
  const content = sh(root, ['cat-file', '-p', `${before}:tracked.txt`], env)
  assert.equal(content, 'tracked, edited by the user\n', '快照存的是工作区内容，不是 HEAD')
  assert.equal(before, after)
  assert.equal(sh(root, ['diff-tree', '-r', '--name-only', before, after], env), '', '两次快照之间无改动')
})
