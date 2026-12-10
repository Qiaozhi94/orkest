/**
 * F015 T006 / FR-002 / FR-004 —— 变更清单与逐文件 hunk（design §4 `listChangeSets` / `diff`）。
 *
 * 工作区是仓库子目录 `sub/`：快照覆盖整个仓库，`other/` 下的改动标 `outsideWorkspace`。hunk 形状同上游
 * `WorkspaceDiffHunk`（三行上下文、带行号）。用户仓库 gc 之后经 alternates 借读的对象被清掉：差异判
 * `snapshot_incomplete`，不抛 git 故障。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { renameSync, rmSync, statSync, utimesSync } from 'node:fs'
import { join } from 'node:path'

import { DEFAULT_MAX_FILE_BYTES, fileDiff, listChanges, locateRepo, readBlob, SnapshotError, takeSnapshot, treeEntry } from '../src/index.ts'
import type { ChangedFile, GitRunner, RepoInfo, SnapshotStore } from '../src/index.ts'
import { blobIdOf, makeRepo, makeRunner, makeStore, numbered, put, sh } from './helpers.ts'

const BIN_A = new Uint8Array([0, 1, 2, 3, 0, 255, 10])
const BIN_B = new Uint8Array([0, 9, 8, 7, 0, 254, 10])

interface Fixture { runner: GitRunner; repo: RepoInfo; store: SnapshotStore; root: string; before: string; after: string }

async function fixture(): Promise<Fixture> {
  const root = makeRepo({
    'sub/mod.txt': numbered(20),
    'sub/del.txt': 'gone\n',
    'sub/old-name.txt': numbered(30),
    'sub/img.bin': BIN_A,
    'sub/big.txt': `${'x'.repeat(300)}\n`,
    'other/out.txt': 'out\n',
  })
  const runner = makeRunner()
  const located = await locateRepo(runner, join(root, 'sub'))
  assert.ok(located.ok)
  const store = makeStore()
  const before = (await takeSnapshot(runner, located.repo, store, {})).tree
  put(root, 'sub/mod.txt', numbered(20, { 10: 'changed 10' }))
  put(root, 'sub/new.txt', 'a\nb\n')
  rmSync(join(root, 'sub/del.txt'))
  renameSync(join(root, 'sub/old-name.txt'), join(root, 'sub/new-name.txt'))
  put(root, 'sub/new-name.txt', numbered(30, { 15: 'renamed 15' }))
  put(root, 'sub/img.bin', BIN_B)
  put(root, 'sub/big.txt', `${'y'.repeat(300)}\n`)
  put(root, 'other/out.txt', 'out changed\n')
  const after = (await takeSnapshot(runner, located.repo, store, {})).tree
  return { runner, repo: located.repo, store, root, before, after }
}

const byPath = (files: readonly ChangedFile[]) => new Map(files.map(f => [f.path, f]))

test('listChanges：新增 / 修改 / 删除 / 重命名 / 二进制 / 超限 / 工作区外，合计与上限', async () => {
  const f = await fixture()
  assert.equal(f.repo.workdirRel, 'sub')
  const s = await listChanges(f.runner, f.repo, f.store, f.before, f.after, { maxFileBytes: 250 })
  const m = byPath(s.files)
  assert.deepEqual([...m.keys()].sort(), ['other/out.txt', 'sub/big.txt', 'sub/del.txt', 'sub/img.bin', 'sub/mod.txt', 'sub/new-name.txt', 'sub/new.txt'])
  assert.deepEqual(m.get('sub/mod.txt'), { path: 'sub/mod.txt', status: 'modified', added: 1, deleted: 1 })
  assert.deepEqual(m.get('sub/new.txt'), { path: 'sub/new.txt', status: 'added', added: 2, deleted: 0 })
  assert.deepEqual(m.get('sub/del.txt'), { path: 'sub/del.txt', status: 'deleted', added: 0, deleted: 1 })
  assert.deepEqual(m.get('sub/new-name.txt'), { path: 'sub/new-name.txt', oldPath: 'sub/old-name.txt', status: 'renamed', added: 1, deleted: 1 })
  assert.deepEqual(m.get('sub/img.bin'), { path: 'sub/img.bin', status: 'modified', added: 0, deleted: 0, binary: true })
  assert.deepEqual(m.get('sub/big.txt'), { path: 'sub/big.txt', status: 'modified', added: 1, deleted: 1, oversized: true })
  assert.deepEqual(m.get('other/out.txt'), { path: 'other/out.txt', status: 'modified', added: 1, deleted: 1, outsideWorkspace: true })
  assert.equal(s.total, 7)
  assert.equal(s.added, 1 + 2 + 0 + 1 + 0 + 1 + 1)
  assert.equal(s.deleted, 1 + 0 + 1 + 1 + 0 + 1 + 1)

  const capped = await listChanges(f.runner, f.repo, f.store, f.before, f.after, { maxFiles: 2 })
  assert.equal(capped.files.length, 2)
  assert.equal(capped.total, 7, 'total 是全部文件数，不受 maxFiles 影响')
  assert.equal(capped.added, s.added)
  assert.equal(byPath((await listChanges(f.runner, f.repo, f.store, f.before, f.after)).files).get('sub/big.txt')?.oversized, undefined, '缺省上限 2 MiB')
  assert.deepEqual(await listChanges(f.runner, f.repo, f.store, f.after, f.after), { files: [], total: 0, added: 0, deleted: 0 })
})

test('fileDiff：三行上下文、带行号的 hunk；新增 / 删除 / 空基线 / 重命名 / 二进制 / 超限', async () => {
  const f = await fixture()
  const d = (path: string, opts?: Parameters<typeof fileDiff>[6]) => fileDiff(f.runner, f.repo, f.store, f.before, f.after, path, opts)
  assert.deepEqual(await d('sub/mod.txt'), {
    kind: 'text', coarse: false,
    hunks: [{ oldStart: 7, oldLines: 7, newStart: 7, newLines: 7, lines: [' line 7', ' line 8', ' line 9', '-line 10', '+changed 10', ' line 11', ' line 12', ' line 13'] }],
  })
  assert.deepEqual(await d('sub/new.txt'), { kind: 'text', coarse: false, hunks: [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: 2, lines: ['+a', '+b'] }] })
  assert.deepEqual(await d('sub/del.txt'), { kind: 'text', coarse: false, hunks: [{ oldStart: 1, oldLines: 1, newStart: 0, newLines: 0, lines: ['-gone'] }] })
  const whole = await fileDiff(f.runner, f.repo, f.store, undefined, f.after, 'sub/mod.txt')
  assert.equal(whole.kind, 'text')
  assert.equal(whole.kind === 'text' && whole.hunks.length, 1)
  assert.deepEqual(whole.kind === 'text' && { ...whole.hunks[0], lines: whole.hunks[0]?.lines.length }, { oldStart: 0, oldLines: 0, newStart: 1, newLines: 20, lines: 20 })
  assert.deepEqual(await d('sub/new-name.txt', { oldPath: 'sub/old-name.txt' }), {
    kind: 'text', coarse: false,
    hunks: [{ oldStart: 12, oldLines: 7, newStart: 12, newLines: 7, lines: [' line 12', ' line 13', ' line 14', '-line 15', '+renamed 15', ' line 16', ' line 17', ' line 18'] }],
  })
  assert.deepEqual(await d('sub/img.bin'), { kind: 'binary' })
  assert.deepEqual(await d('sub/big.txt', { maxFileBytes: 200 }), { kind: 'oversized' })
  assert.equal((await d('sub/big.txt')).kind, 'text')
  assert.deepEqual(await d('sub/unchanged-or-absent.txt'), { kind: 'text', coarse: false, hunks: [] })
  assert.equal(DEFAULT_MAX_FILE_BYTES, 2 * 1024 * 1024)
})

test('treeEntry / readBlob：普通文件给 mode + blob + 大小；目录与不存在为 undefined；超上限抛 output_too_large', async () => {
  const f = await fixture()
  const e = await treeEntry(f.runner, f.repo, f.store, f.after, 'sub/mod.txt')
  assert.ok(e)
  assert.equal(e.mode, '100644')
  assert.equal(e.size, Buffer.byteLength(numbered(20, { 10: 'changed 10' })))
  assert.equal(await treeEntry(f.runner, f.repo, f.store, f.after, 'sub'), undefined)
  assert.equal(await treeEntry(f.runner, f.repo, f.store, f.after, 'sub/del.txt'), undefined)
  const bytes = await readBlob(f.runner, f.repo, f.store, e.blob, 1000)
  assert.equal(Buffer.from(bytes).toString('utf8'), numbered(20, { 10: 'changed 10' }))
  await assert.rejects(readBlob(f.runner, f.repo, f.store, e.blob, 5), (x: unknown) => x instanceof SnapshotError && x.code === 'output_too_large')
  const bin = await treeEntry(f.runner, f.repo, f.store, f.after, 'sub/img.bin')
  assert.ok(bin)
  assert.deepEqual([...await readBlob(f.runner, f.repo, f.store, bin.blob, 100)], [...BIN_B], '二进制按字节原样读出')
})

test('用户仓库 gc 之后：缺 blob 的文件标 snapshotIncomplete、fileDiff 判 snapshot_incomplete；缺树时整体 snapshot_incomplete', async () => {
  const root = makeRepo({ 'keep.txt': 'keep\n' })
  put(root, 'c.txt', 'alpha\n')
  sh(root, ['add', '-A'])
  sh(root, ['commit', '-q', '-m', 'add c'])
  const runner = makeRunner()
  const located = await locateRepo(runner, root)
  assert.ok(located.ok)
  const store = makeStore()
  // 干净工作区：快照树就是 HEAD 的树，已在仓库里、不进私有对象目录
  const cleanBefore = (await takeSnapshot(runner, located.repo, store, {})).tree
  put(root, 'u.txt', 'untracked\n')
  // 带未跟踪文件：树是新的（进私有目录），但 c.txt 的 blob 仍只在仓库里
  const before = (await takeSnapshot(runner, located.repo, store, {})).tree
  const alpha = sh(root, ['rev-parse', 'HEAD:c.txt']).trim()
  put(root, 'c.txt', 'beta\n')
  const after = (await takeSnapshot(runner, located.repo, store, {})).tree
  sh(root, ['reset', '-q', '--hard', 'HEAD~1'])
  sh(root, ['reflog', 'expire', '--expire=now', '--all'])
  sh(root, ['gc', '-q', '--prune=now'])
  assert.throws(() => sh(root, ['cat-file', '-e', alpha]), '夹具：alpha 已被 gc 清掉')

  const s = await listChanges(runner, located.repo, store, before, after)
  assert.deepEqual(s.files, [{ path: 'c.txt', status: 'modified', added: 0, deleted: 0, snapshotIncomplete: true }])
  assert.deepEqual(await fileDiff(runner, located.repo, store, before, after, 'c.txt'), { kind: 'snapshot_incomplete' })
  await assert.rejects(readBlob(runner, located.repo, store, alpha, 100), (x: unknown) => x instanceof SnapshotError && x.code === 'snapshot_incomplete')
  await assert.rejects(listChanges(runner, located.repo, store, cleanBefore, after), (x: unknown) => x instanceof SnapshotError && x.code === 'snapshot_incomplete')
  assert.deepEqual(await fileDiff(runner, located.repo, store, cleanBefore, after, 'c.txt'), { kind: 'snapshot_incomplete' })
})

test('racy 条目：与用户上次 add 同一秒内改过、大小不变的文件照样进快照（临时 index 保留仓库 index 的 mtime）', async () => {
  const root = makeRepo({ 'r.txt': 'aaaa\n' })
  sh(root, ['config', 'core.trustctime', 'false'])
  const runner = makeRunner()
  const located = await locateRepo(runner, root)
  assert.ok(located.ok)
  const store = makeStore()
  const before = (await takeSnapshot(runner, located.repo, store, {})).tree
  const original = statSync(join(root, 'r.txt'))
  put(root, 'r.txt', 'bbbb\n')
  // 文件 stat 退回与 index 条目一致；index 文件的 mtime 也拨到同一刻——条目是 racy 的，git 必须重读内容
  utimesSync(join(root, 'r.txt'), original.atime, original.mtime)
  utimesSync(join(root, '.git', 'index'), original.atime, original.mtime)
  const after = (await takeSnapshot(runner, located.repo, store, {})).tree
  const s = await listChanges(runner, located.repo, store, before, after)
  assert.deepEqual(s.files, [{ path: 'r.txt', status: 'modified', added: 1, deleted: 1 }])
})

test('fileDiff：文件与同名目录互换时只给该路径自己的 blob 差异，目录下的文件不混进来、超限只按自己的 blob 判', async () => {
  const root = makeRepo({ 'd': numbered(3), 'e/inner.txt': 'inner\n' })
  const runner = makeRunner()
  const located = await locateRepo(runner, root)
  assert.ok(located.ok)
  const store = makeStore()
  const before = (await takeSnapshot(runner, located.repo, store, {})).tree
  rmSync(join(root, 'd'))
  put(root, 'd/big.txt', numbered(400))
  put(root, 'd/small.txt', 'small\n')
  rmSync(join(root, 'e'), { recursive: true })
  put(root, 'e', 'e is a file now\n')
  const after = (await takeSnapshot(runner, located.repo, store, {})).tree
  const opts = { maxFileBytes: 1000 }
  const removal = { kind: 'text', coarse: false, hunks: [{ oldStart: 1, oldLines: 3, newStart: 0, newLines: 0, lines: ['-line 1', '-line 2', '-line 3'] }] }
  assert.deepEqual(await fileDiff(runner, located.repo, store, before, after, 'd', opts), removal, '文件 d 换成目录 d/：只有 d 的删除')
  assert.deepEqual(await fileDiff(runner, located.repo, store, after, before, 'd', opts), {
    kind: 'text', coarse: false, hunks: [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: 3, lines: ['+line 1', '+line 2', '+line 3'] }],
  }, '反向：目录 d/ 换回文件 d，只有 d 的新增')
  assert.deepEqual(await fileDiff(runner, located.repo, store, before, after, 'e', opts), {
    kind: 'text', coarse: false, hunks: [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: 1, lines: ['+e is a file now'] }],
  }, '目录 e/ 换成文件 e：只有 e 的新增')
  assert.deepEqual(await fileDiff(runner, located.repo, store, before, after, 'd/big.txt', opts), { kind: 'oversized' })
  assert.deepEqual(await fileDiff(runner, located.repo, store, before, after, 'd/small.txt', opts), {
    kind: 'text', coarse: false, hunks: [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: 1, lines: ['+small'] }],
  })
})

test('F015-CODE-022：子模块（gitlink）换了提交——差异给出新旧提交 id，不是空白；提交没变才是空差异', async () => {
  const root = makeRepo({ 'a.md': 'a\n' })
  const sub = join(root, 'sub')
  put(root, 'sub/x.txt', 'x\n')
  const commit = (msg: string): string => {
    sh(sub, ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '--allow-empty', '-m', msg])
    return sh(sub, ['rev-parse', 'HEAD']).trim()
  }
  sh(sub, ['init', '-q'])
  sh(sub, ['add', '-A'])
  const c1 = commit('one')
  sh(root, ['add', 'sub'])
  const runner = makeRunner()
  const located = await locateRepo(runner, root)
  assert.ok(located.ok)
  const store = makeStore()
  const before = (await takeSnapshot(runner, located.repo, store, {})).tree
  const c2 = commit('two')
  const after = (await takeSnapshot(runner, located.repo, store, {})).tree
  assert.deepEqual(await fileDiff(runner, located.repo, store, before, after, 'sub'), {
    kind: 'text', coarse: false, hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: [`-Subproject commit ${c1}`, `+Subproject commit ${c2}`] }],
  })
  assert.deepEqual(await fileDiff(runner, located.repo, store, after, after, 'sub'), { kind: 'text', coarse: false, hunks: [] })
})

test('已知限制（CODE-010）：eol 等属性转换照常进行——快照里的 blob 是 git 规范化后的内容，不是盘上原始字节', async () => {
  const root = makeRepo({ '.gitattributes': '*.txt text eol=crlf\n', 'keep.md': 'keep\n' })
  put(root, 'w.txt', 'one\r\ntwo\r\n')
  const runner = makeRunner()
  const located = await locateRepo(runner, root)
  assert.ok(located.ok)
  const store = makeStore()
  const { tree } = await takeSnapshot(runner, located.repo, store, {})
  const e = await treeEntry(runner, located.repo, store, tree, 'w.txt')
  assert.ok(e)
  // 与用户自己 `git add` 得到的 blob 一致（前后快照与 HEAD 同一口径，差异不会因换行整文件变化），但与盘上字节不同
  assert.equal(Buffer.from(await readBlob(runner, located.repo, store, e.blob, 100)).toString('utf8'), 'one\ntwo\n')
  assert.equal(e.blob, sh(root, ['hash-object', '--', 'w.txt']).trim())
})

test('assume-unchanged 条目：改动与删除照样进快照（只清临时 index 里的位，用户 index 的位原样保留）', async () => {
  const root = makeRepo({ 'a.txt': 'alpha\n', 'dir x/-n.txt': 'dash\n', 'gone.txt': 'gone\n', 'keep.txt': 'keep\n' })
  sh(root, ['update-index', '--assume-unchanged', '--', 'a.txt', 'dir x/-n.txt', 'gone.txt'])
  const runner = makeRunner()
  const located = await locateRepo(runner, root)
  assert.ok(located.ok)
  const store = makeStore()
  const before = (await takeSnapshot(runner, located.repo, store, {})).tree
  put(root, 'a.txt', 'alpha, edited by the member\n')
  put(root, 'dir x/-n.txt', 'dash, edited\n')
  rmSync(join(root, 'gone.txt'))
  const after = (await takeSnapshot(runner, located.repo, store, {})).tree
  const s = await listChanges(runner, located.repo, store, before, after)
  assert.deepEqual(s.files.map(f => `${f.status} ${f.path}`).sort(), ['deleted gone.txt', 'modified a.txt', 'modified dir x/-n.txt'])
  const e = await treeEntry(runner, located.repo, store, after, 'a.txt')
  assert.equal(e?.blob, blobIdOf(root, 'a.txt'), '后快照树里是改动后的 blob，不是 index 里的旧 blob')
  const flags = sh(root, ['ls-files', '-v', '-z']).split('\0').filter(Boolean).sort()
  assert.deepEqual(flags, ['H keep.txt', 'h a.txt', 'h dir x/-n.txt', 'h gone.txt'], '用户 index 的 assume-unchanged 位不动')
})
