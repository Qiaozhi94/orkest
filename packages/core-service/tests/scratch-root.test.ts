/**
 * F043 T004（`FR-004`、`IR-003`、`NFR-002`、`AC-004`、`AC-010`）—— 草稿根取值与落盘端口（真实文件系统）。
 *
 * - 根：配置优先（只收绝对路径）→ profile 数据根下 `orkest/scratch` → 都没有即 `no_root`，不退回任何目录。
 * - 准备：从父目录起找 `.git`，命中即 `inside_git` 且不建目录；草稿目录自身的 `.git` 放行（F043-DOC-004）；0700；真实路径；
 *   被删后重建报 `created`。不起子进程（结构断言见 `runner-local` 的 `process.test.ts`）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createScratchPort, enclosingGitRoot, NO_SCRATCH_ROOT, prepareScratchDir, scratchRootOf } from '../src/scratch-port.ts'

const temp = (): string => realpathSync(mkdtempSync(join(tmpdir(), 'f043-root-')))

test('根：配置优先；留空取 profile 数据根下 orkest/scratch；都没有即 no_root（不退回启动目录）', () => {
  assert.deepEqual(scratchRootOf('/data/scratch', '/p'), { ok: true, path: '/data/scratch' })
  assert.deepEqual(scratchRootOf('  ', '/p'), { ok: true, path: '/p/orkest/scratch' })
  assert.deepEqual(scratchRootOf(undefined, '/p'), { ok: true, path: '/p/orkest/scratch' })
  assert.deepEqual(scratchRootOf(undefined, undefined), { ok: false, reason: 'no_root', detail: NO_SCRATCH_ROOT })
  assert.deepEqual(scratchRootOf('', ''), { ok: false, reason: 'no_root', detail: NO_SCRATCH_ROOT })
})

test('根：相对路径不收（不按启动目录解释）', () => {
  const r = scratchRootOf('scratch', '/p')
  assert.equal(r.ok, false)
  assert.match(r.ok ? '' : r.detail, /绝对路径/u)
})

test('端口的根现读：改配置后新调用即用新根（已记录的作用域由调用方沿用记录，AC-010）', () => {
  let configured: string | undefined = '/a'
  const port = createScratchPort(() => scratchRootOf(configured, undefined))
  assert.deepEqual(port.root(), { ok: true, path: '/a' })
  configured = '/b'
  assert.deepEqual(port.root(), { ok: true, path: '/b' })
})

test('准备：不存在即建（0700、真实路径、created）；再准备不重建', async () => {
  const root = temp()
  try {
    const path = join(root, 'scratch', 'task-x')
    const first = await prepareScratchDir(path)
    assert.deepEqual(first, { ok: true, path, created: true })
    assert.equal(statSync(path).mode & 0o777, 0o700)
    assert.deepEqual(await prepareScratchDir(path), { ok: true, path, created: false })
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('准备：用户删掉后再准备，按原路径重建为空目录并报 created', async () => {
  const root = temp()
  try {
    const path = join(root, 'task-x')
    await prepareScratchDir(path)
    writeFileSync(join(path, 'note.txt'), 'x')
    rmSync(path, { recursive: true, force: true })
    const again = await prepareScratchDir(path)
    assert.deepEqual(again, { ok: true, path, created: true })
    assert.equal(existsSync(join(path, 'note.txt')), false)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('准备：草稿根位于 git 工作树内（含 worktree / 子模块的 .git 文件）→ inside_git，不建目录', async () => {
  const root = temp()
  try {
    mkdirSync(join(root, 'repo', '.git'), { recursive: true })
    const inRepo = join(root, 'repo', 'scratch', 'task-x')
    const r = await prepareScratchDir(inRepo)
    assert.equal(r.ok, false)
    assert.deepEqual(r.ok ? undefined : [r.reason, r.repoRoot], ['inside_git', join(root, 'repo')])
    assert.equal(existsSync(join(root, 'repo', 'scratch')), false, '命中即拒、不建')
    mkdirSync(join(root, 'wt'))
    writeFileSync(join(root, 'wt', '.git'), 'gitdir: /elsewhere\n')
    const inWorktree = await prepareScratchDir(join(root, 'wt', 's', 'task-y'))
    assert.equal(inWorktree.ok ? 'ok' : inWorktree.reason, 'inside_git')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('准备：草稿目录自身被成员 git init 后照常可用（只看父目录起的上级，F043-DOC-004）', async () => {
  const root = temp()
  try {
    const path = join(root, 'task-x')
    await prepareScratchDir(path)
    mkdirSync(join(path, '.git'))
    assert.deepEqual(await prepareScratchDir(path), { ok: true, path, created: false })
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('准备：经符号链接落进别的仓库 → 按真实路径再核一次，inside_git', async () => {
  const root = temp()
  try {
    mkdirSync(join(root, 'repo', '.git'), { recursive: true })
    mkdirSync(join(root, 'repo', 'inner'))
    symlinkSync(join(root, 'repo', 'inner'), join(root, 'link'))
    const r = await prepareScratchDir(join(root, 'link', 'task-x'))
    assert.equal(r.ok ? 'ok' : r.reason, 'inside_git')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('准备：建不出来（父路径是普通文件）→ mkdir_failed，带路径', async () => {
  const root = temp()
  try {
    writeFileSync(join(root, 'file'), 'x')
    const path = join(root, 'file', 'task-x')
    const r = await prepareScratchDir(path)
    assert.deepEqual(r.ok ? undefined : [r.reason, r.path], ['mkdir_failed', path])
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('git 查找：从给定目录自下而上，命中返回所在目录；没有即 undefined', async () => {
  const root = temp()
  try {
    mkdirSync(join(root, 'a', 'b'), { recursive: true })
    assert.equal(await enclosingGitRoot(join(root, 'a', 'b')), undefined)
    mkdirSync(join(root, 'a', '.git'))
    assert.equal(await enclosingGitRoot(join(root, 'a', 'b')), join(root, 'a'))
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('结构：落盘端口不导入 child_process（#1，git 查找不起子进程）', () => {
  const source = readFileSync(new URL('../src/scratch-port.ts', import.meta.url), 'utf8')
  assert.doesNotMatch(source, /child_process/u)
})

test('准备：草稿目录自身是指向别的仓库的符号链接 → 不建、按目标判 inside_git；悬空链接 → mkdir_failed（F043-CODE-009）', async () => {
  const root = temp()
  try {
    mkdirSync(join(root, 'repo', '.git'), { recursive: true })
    mkdirSync(join(root, 'repo', 'inner'))
    symlinkSync(join(root, 'repo', 'inner'), join(root, 'task-x'))
    const r = await prepareScratchDir(join(root, 'task-x'))
    assert.equal(r.ok ? 'ok' : r.reason, 'inside_git')
    symlinkSync(join(root, 'nowhere'), join(root, 'task-y'))
    const dangling = await prepareScratchDir(join(root, 'task-y'))
    assert.equal(dangling.ok ? 'ok' : dangling.reason, 'mkdir_failed')
    assert.equal(existsSync(join(root, 'nowhere')), false, '悬空链接不被顺手建出目标')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('端口的根：不同步碰文件系统；后台取得或 prepare 回填之后给真实路径（F043-CODE-010 / CODE-014）', async () => {
  const root = temp()
  try {
    mkdirSync(join(root, 'real-root'))
    symlinkSync(join(root, 'real-root'), join(root, 'link-root'))
    const port = createScratchPort(() => ({ ok: true, path: join(root, 'link-root') }))
    assert.deepEqual(port.root(), { ok: true, path: join(root, 'link-root') }, '第一次读：给原样的根（真实路径在后台取）')
    await new Promise(r => setTimeout(r, 20))
    const shown = port.root()
    assert.deepEqual(shown, { ok: true, path: join(root, 'real-root') }, '后台取到后给真实路径')
    const prepared = await port.prepare(join(shown.ok ? shown.path : '', 'task-z'))
    assert.deepEqual(prepared, { ok: true, path: join(root, 'real-root', 'task-z'), created: true }, '预览路径 = 交付真实路径')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('端口的根：根还不存在时不报错、不阻塞，第一次 prepare 建出后回填真实路径（F043-CODE-014）', async () => {
  const root = temp()
  try {
    mkdirSync(join(root, 'real'))
    symlinkSync(join(root, 'real'), join(root, 'link'))
    const port = createScratchPort(() => ({ ok: true, path: join(root, 'link', 'scratch') }))
    assert.deepEqual(port.root(), { ok: true, path: join(root, 'link', 'scratch') })
    const out = await port.prepare(join(root, 'link', 'scratch', 'task-a'))
    assert.deepEqual(out, { ok: true, path: join(root, 'real', 'scratch', 'task-a'), created: true })
    assert.deepEqual(port.root(), { ok: true, path: join(root, 'real', 'scratch') }, 'prepare 之后回填')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('结构：端口不调用同步文件接口（F043-CODE-014）', () => {
  const source = readFileSync(new URL('../src/scratch-port.ts', import.meta.url), 'utf8')
  assert.doesNotMatch(source, /Sync\(/u)
})
