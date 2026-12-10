/**
 * F012 T007（`FR-010`、`IR-003`、`NFR-001` / `NFR-003`、`AC-010`；静默失效 #32 同型）—— 项目文件的只读接口。
 *
 * 页面给的路径不可信：穿越、根外符号链接、`.git`（远端地址里可能有 token）都要拒，读取瞬间被替换也要拦下。
 * 全部用真实目录与真实符号链接。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { lstat } from 'node:fs/promises'
import { linkSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { MAX_PROJECT_DIR_ENTRIES, MAX_PROJECT_FILE_BYTES, ProjectFiles } from '../src/project-files.ts'
import type { ProjectDirListing, ProjectFileContent } from '../src/project-files.ts'
import { ProjectService } from '../src/project-service.ts'
import { SerialQueue } from '../src/queue.ts'
import { openVerifiedFile } from '../src/guarded-read.ts'
import type { Rejection } from '../src/dispatch-types.ts'
import { coreFixture } from './support/core.ts'
import type { CoreFixture } from './support/core.ts'

interface Ctx {
  readonly f: CoreFixture; readonly files: ProjectFiles; readonly projects: ProjectService; readonly root: string; readonly main: string; readonly outside: string
  readonly projectId: string; readonly repoId: string
  list(path?: string): Promise<ProjectDirListing | Rejection>
  read(path: string): Promise<ProjectFileContent | Rejection>
}

async function withCtx(run: (c: Ctx) => Promise<void>): Promise<void> {
  const f = await coreFixture()
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'f012-files-')))
  const main = join(root, 'main')
  const outside = join(root, 'outside')
  mkdirSync(main); mkdirSync(outside)
  writeFileSync(join(outside, 'secret.txt'), 'TOP-SECRET')
  const queue = new SerialQueue()
  const projects = new ProjectService({ store: f.store, now: f.now, inDispatchQueue: task => queue.run(task) })
  const made = await projects.createProject({ path: main, idempotencyKey: 'k' })
  if ('ok' in made || made.primary === undefined) throw new Error('建项目失败')
  const files = new ProjectFiles({ store: f.store })
  const { project_id: projectId } = made
  const { repo_id: repoId } = made.primary
  try {
    await run({
      f, files, projects, root, main, outside, projectId, repoId,
      list: (path = '') => files.listDir({ projectId, repoId, path }),
      read: path => files.readFile({ projectId, repoId, path }),
    })
  } finally { await f.close(); rmSync(root, { recursive: true, force: true }) }
}

const code = (v: unknown): string | undefined => ((v as Rejection).ok === false ? (v as Rejection).code : undefined)
function okList(v: ProjectDirListing | Rejection): ProjectDirListing { if ('ok' in v) throw new Error(`${v.code} ${v.message}`); return v }
function okRead(v: ProjectFileContent | Rejection): ProjectFileContent { if ('ok' in v) throw new Error(`${v.code} ${v.message}`); return v }

test('列目录：目录在前，按名称排序；不列 .git；子目录按需；路径用相对 POSIX 形式', () => withCtx(async ({ main, list }) => {
  mkdirSync(join(main, '.git')); mkdirSync(join(main, 'src')); mkdirSync(join(main, 'docs'))
  writeFileSync(join(main, 'b.txt'), 'b'); writeFileSync(join(main, 'a.txt'), 'a'); writeFileSync(join(main, 'src', 'x.ts'), 'x')
  const top = okList(await list())
  assert.deepEqual(top.entries.map(e => [e.name, e.kind, e.path]), [['docs', 'directory', 'docs'], ['src', 'directory', 'src'], ['a.txt', 'file', 'a.txt'], ['b.txt', 'file', 'b.txt']])
  assert.equal(top.truncated, false)
  assert.deepEqual(okList(await list('src')).entries.map(e => e.path), ['src/x.ts'])
}))

test('列目录上限：超出写明已截断（NFR-001）', () => withCtx(async ({ main, list }) => {
  for (let i = 0; i <= MAX_PROJECT_DIR_ENTRIES; i += 1) writeFileSync(join(main, `f${String(i).padStart(5, '0')}`), '')
  const out = okList(await list())
  assert.equal(out.entries.length, MAX_PROJECT_DIR_ENTRIES)
  assert.equal(out.truncated, true)
}))

test('读文本文件；空文件；不存在；是目录', () => withCtx(async ({ main, read }) => {
  writeFileSync(join(main, 'a.txt'), '你好\n'); writeFileSync(join(main, 'empty'), ''); mkdirSync(join(main, 'dir'))
  assert.deepEqual([okRead(await read('a.txt')).content, okRead(await read('a.txt')).size], ['你好\n', 7])
  assert.equal(okRead(await read('empty')).content, '')
  assert.equal(code(await read('nope')), 'path_not_found')
  assert.equal(code(await read('dir')), 'path_not_found')
}))

test('大文件与二进制按错误码（NFR-001）', () => withCtx(async ({ main, read }) => {
  writeFileSync(join(main, 'big'), Buffer.alloc(MAX_PROJECT_FILE_BYTES + 1, 97))
  writeFileSync(join(main, 'nul'), Buffer.from([97, 0, 98]))
  writeFileSync(join(main, 'latin1'), Buffer.from([0xff, 0xfe, 0x41]))
  assert.equal(code(await read('big')), 'too_large')
  assert.equal(code(await read('nul')), 'binary')
  assert.equal(code(await read('latin1')), 'binary')
  writeFileSync(join(main, 'edge'), Buffer.alloc(MAX_PROJECT_FILE_BYTES, 97))
  assert.equal(okRead(await read('edge')).size, MAX_PROJECT_FILE_BYTES, '刚好上限可读')
}))

test('路径穿越：.. / 绝对路径 / 非字符串 / NUL 都拒，且不读目标', () => withCtx(async ({ read, list, outside }) => {
  for (const bad of ['../outside/secret.txt', 'a/../../outside/secret.txt', join(outside, 'secret.txt'), '..', 'x\0y']) {
    const out = await read(bad)
    assert.equal(code(out), 'path_outside_root', bad)
    assert.doesNotMatch(JSON.stringify(out), /TOP-SECRET/u)
    assert.equal(code(await list(bad)), 'path_outside_root', bad)
  }
  assert.equal(code(await read(42 as never)), 'invalid_input')
}))

test('根外符号链接：文件、目录都拒；列目录标明越界，不读目标（US-005 场景 3）', () => withCtx(async ({ main, outside, read, list }) => {
  symlinkSync(join(outside, 'secret.txt'), join(main, 'link-file'))
  symlinkSync(outside, join(main, 'link-dir'))
  const out = await read('link-file')
  assert.equal(code(out), 'path_outside_root')
  assert.doesNotMatch(JSON.stringify(out), /TOP-SECRET/u)
  assert.equal(code(await read('link-dir/secret.txt')), 'path_outside_root', '中间一级是链接')
  assert.equal(code(await read('link-dir')), 'path_outside_root', '指向根外目录：报越界，不对根外路径做 lstat')
  assert.equal(code(await list('link-dir')), 'path_outside_root')
  const entries = okList(await list()).entries
  assert.deepEqual(entries.map(e => [e.name, e.kind, e.link]).sort(), [['link-dir', 'symlink', 'outside'], ['link-file', 'symlink', 'outside']])
}))

test('指向根外的大文件：报越界而不是过大', () => withCtx(async ({ main, outside, read }) => {
  writeFileSync(join(outside, 'huge'), Buffer.alloc(MAX_PROJECT_FILE_BYTES + 1, 97))
  symlinkSync(join(outside, 'huge'), join(main, 'to-huge'))
  assert.equal(code(await read('to-huge')), 'path_outside_root')
}))

test('校验之后中间目录被换成指向 .git 的链接（同 inode 的硬链接）：打开后按 fd 真实路径拦下', () => withCtx(async ({ f, main, projectId, repoId }) => {
  mkdirSync(join(main, '.git'))
  mkdirSync(join(main, 'mid'))
  writeFileSync(join(main, 'mid', 'x'), 'token@secret')
  linkSync(join(main, 'mid', 'x'), join(main, '.git', 'x'))
  const files = new ProjectFiles({
    store: f.store,
    beforeOpen: async () => { renameSync(join(main, 'mid'), join(main, 'mid-old')); symlinkSync(join(main, '.git'), join(main, 'mid')) },
  })
  const out = await files.readFile({ projectId, repoId, path: 'mid/x' })
  assert.equal(code(out), 'path_outside_root')
  assert.doesNotMatch(JSON.stringify(out), /token@/u)
}))

test('F012-CODE-010：复核之后中间目录被换成指向根外的链接——按打开的 fd 复核，拦下且不列出根外文件名', () => withCtx(async ({ f, main, outside, projectId, repoId }) => {
  mkdirSync(join(main, 'mid', 'sub'), { recursive: true })
  writeFileSync(join(main, 'mid', 'sub', 'inner.txt'), 'x')
  mkdirSync(join(outside, 'sub'))
  writeFileSync(join(outside, 'sub', 'outside-name.txt'), 'x')
  const files = new ProjectFiles({
    store: f.store,
    beforeOpen: async () => { renameSync(join(main, 'mid'), join(main, 'mid-old')); symlinkSync(outside, join(main, 'mid')) },
  })
  const out = await files.listDir({ projectId, repoId, path: 'mid/sub' })
  assert.equal(code(out), 'path_outside_root')
  assert.doesNotMatch(JSON.stringify(out), /outside-name/u)
}))

test('F012-CODE-010：复核之后要列的目录本身被换成链接——打开即失败（O_NOFOLLOW），不跟着列', () => withCtx(async ({ f, main, outside, projectId, repoId }) => {
  mkdirSync(join(main, 'mid'))
  writeFileSync(join(outside, 'outside-name.txt'), 'x')
  const files = new ProjectFiles({
    store: f.store,
    beforeOpen: async () => { renameSync(join(main, 'mid'), join(main, 'mid-old')); symlinkSync(outside, join(main, 'mid')) },
  })
  const out = await files.listDir({ projectId, repoId, path: 'mid' })
  assert.ok(code(out) !== undefined, JSON.stringify(out))
  assert.doesNotMatch(JSON.stringify(out), /outside-name/u)
}))

test('根内符号链接：指向文件可预览；指向目录标记但不展开（防环）；断链如实标', () => withCtx(async ({ main, read, list }) => {
  mkdirSync(join(main, 'real'))
  writeFileSync(join(main, 'real', 'f.txt'), 'inner')
  symlinkSync(join(main, 'real', 'f.txt'), join(main, 'to-file'))
  symlinkSync(join(main, 'real'), join(main, 'to-dir'))
  symlinkSync(join(main, 'gone'), join(main, 'broken'))
  assert.equal(okRead(await read('to-file')).content, 'inner')
  const kinds = Object.fromEntries(okList(await list()).entries.map(e => [e.name, e.link]))
  assert.deepEqual([kinds['to-file'], kinds['to-dir'], kinds['broken']], ['file', 'directory', 'broken'])
  assert.equal(code(await list('to-dir')), 'path_not_found', '指向目录的链接不展开')
  assert.equal(code(await read('broken')), 'path_not_found')
}))

test('.git 不列也不读：直接、大小写、子路径、指向它的链接都拒；根路径本身带 .git 段不受影响', () => withCtx(async ({ main, root, read, list, projects, files }) => {
  mkdirSync(join(main, '.git'))
  writeFileSync(join(main, '.git', 'config'), 'url = https://token@example.com/x.git')
  symlinkSync(join(main, '.git', 'config'), join(main, 'cfg'))
  symlinkSync(join(main, '.git'), join(main, 'gitdir'))
  for (const bad of ['.git/config', '.git', 'sub/../.git/config', '.GIT/config', 'cfg', 'gitdir/config']) {
    const out = await read(bad)
    assert.equal(code(out), 'path_outside_root', bad)
    assert.doesNotMatch(JSON.stringify(out), /token@/u)
  }
  assert.equal(code(await list('.git')), 'path_outside_root')
  const entries = okList(await list()).entries
  assert.equal(entries.some(e => e.name === '.git'), false)
  assert.equal(entries.find(e => e.name === 'cfg')?.link, 'outside', '指向 .git 的链接按越界标')
  // 主目录在 xxx/.git/worktrees 之类的路径下（根本身带 .git 段）：只看相对根的部分。
  const weird = join(root, 'host', '.git', 'wt')
  mkdirSync(weird, { recursive: true })
  writeFileSync(join(weird, 'ok.txt'), 'fine')
  const made = await projects.createProject({ path: weird, idempotencyKey: 'weird' })
  if ('ok' in made || made.primary === undefined) throw new Error('建项目失败')
  assert.equal(okRead(await files.readFile({ projectId: made.project_id, repoId: made.primary.repo_id, path: 'ok.txt' })).content, 'fine')
}))

test('读取瞬间被替换（#32）：lstat 之后换成指向根外的链接、换了别的文件、中间目录换成链接，都拦下', () => withCtx(async ({ main, outside, root }) => {
  const victim = join(main, 'v.txt')
  writeFileSync(victim, 'ok')
  const before = await lstat(victim)
  // 硬链接保住原 inode：否则删掉后文件系统可能把同一个 inode 号立刻分给新文件（远端 CI 实测），「换了 inode」就不成立。
  linkSync(victim, join(root, 'keep-original-inode'))
  rmSync(victim)
  symlinkSync(join(outside, 'secret.txt'), victim)
  assert.equal((await openVerifiedFile(main, victim, before, 1024) as { rejected?: string }).rejected, 'symlink', '最后一级换成链接：O_NOFOLLOW')
  rmSync(victim)
  writeFileSync(victim, 'different inode')
  const opened = await openVerifiedFile(main, victim, before, 1024)
  if (opened.ok) await opened.handle.close()
  assert.notEqual((await lstat(victim)).ino, before.ino, '前提：新文件的 inode 与原来不同')
  assert.equal((opened as { rejected?: string }).rejected, 'unreadable', '换了 inode')

  mkdirSync(join(main, 'mid'))
  writeFileSync(join(main, 'mid', 'x'), 'ok')
  const mid = await lstat(join(main, 'mid', 'x'))
  renameSync(join(main, 'mid'), join(main, 'mid-old'))
  symlinkSync(outside, join(main, 'mid'))
  writeFileSync(join(outside, 'x'), 'outside')
  assert.equal((await openVerifiedFile(main, join(main, 'mid', 'x'), mid, 1024) as { rejected?: string }).rejected, 'outside_workspace', '中间目录换成链接：fd 真实路径复核')
}))

test('根不可用：目录被删、被换成指向别处的链接（真实路径变了）', () => withCtx(async ({ main, outside, read, list }) => {
  writeFileSync(join(main, 'a.txt'), 'a')
  renameSync(main, `${main}-moved`)
  assert.equal(code(await read('a.txt')), 'root_unavailable')
  assert.equal(code(await list()), 'root_unavailable')
  symlinkSync(outside, main)
  const out = await read('secret.txt')
  assert.equal(code(out), 'root_unavailable', '主目录路径现在指向别处，不跟着读')
  assert.doesNotMatch(JSON.stringify(out), /TOP-SECRET/u)
}))

test('代码仓归属：项目不存在、repo 不属于该项目、已移除的参考仓都拒；参考仓可读', () => withCtx(async ({ root, files, projects, projectId, repoId }) => {
  const ref = join(root, 'ref')
  mkdirSync(ref)
  writeFileSync(join(ref, 'r.txt'), 'ref')
  const added = await projects.addRepo({ projectId, path: ref })
  if ('ok' in added) throw new Error(added.message)
  assert.equal(okRead(await files.readFile({ projectId, repoId: added.repo_id, path: 'r.txt' })).content, 'ref')
  assert.equal(code(await files.readFile({ projectId: 'prj_none', repoId, path: 'r.txt' })), 'project_not_found')
  assert.equal(code(await files.readFile({ projectId, repoId: 'rep_none', path: 'r.txt' })), 'repo_not_found')
  const other = join(root, 'other')
  mkdirSync(other)
  const second = await projects.createProject({ path: other, idempotencyKey: 'k2' })
  if ('ok' in second) throw new Error(second.message)
  assert.equal(code(await files.readFile({ projectId: second.project_id, repoId, path: 'r.txt' })), 'repo_not_found', 'repo 属于别的项目')
  await projects.removeRepo({ projectId, repoId: added.repo_id })
  assert.equal(code(await files.readFile({ projectId, repoId: added.repo_id, path: 'r.txt' })), 'repo_not_found', '已移除')
}))
