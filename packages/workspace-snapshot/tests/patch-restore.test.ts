/**
 * F015 T007 / FR-003 —— 正向 / 反向补丁与恢复预览（design §4 `patch` / `restorePreview`）。
 *
 * 补丁：`git diff --binary` 形态、流式写文件、能被 `git apply` 接受（在快照前 / 后两份工作区副本上实施并比对内容）；
 * 超过上限返回 `patch_too_large` 并列出最大的几个文件。恢复预览：当前内容经「以前快照树为种子、只 add 选中路径」的
 * 临时树取得——私有对象库只多出选中路径的对象，用户工作区与 `.git` 不动。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { locateRepo, PATCH_MAX_BYTES, restorePreview, SnapshotError, takeSnapshot, writePatch } from '../src/index.ts'
import type { FileDiff, GitRunner, RepoInfo, SnapshotStore } from '../src/index.ts'
import { blobIdOf, fingerprint, looseObjects, makeRepo, makeRunner, makeStore, numbered, put, sh, tempDir } from './helpers.ts'

const BIN_A = new Uint8Array([0, 1, 2, 3, 0, 255, 10])
const BIN_B = new Uint8Array([0, 9, 8, 7, 0, 254, 10, 0, 0])

interface Fixture { runner: GitRunner; repo: RepoInfo; store: SnapshotStore; root: string; before: string; after: string; copyBefore: string; copyAfter: string }

function copyOf(root: string): string {
  const dir = join(tempDir('copy'), 'repo')
  cpSync(root, dir, { recursive: true })
  return dir
}

async function fixture(): Promise<Fixture> {
  const root = makeRepo({ 'a.txt': numbered(10), 'gone.txt': 'gone\n', 'ren-old.txt': numbered(20), 'img.bin': BIN_A, 'keep.txt': 'keep\n' })
  const runner = makeRunner()
  const located = await locateRepo(runner, root)
  assert.ok(located.ok)
  const store = makeStore()
  const copyBefore = copyOf(root)
  const before = (await takeSnapshot(runner, located.repo, store, {})).tree
  put(root, 'a.txt', numbered(10, { 4: 'edited 4' }))
  put(root, 'new.txt', 'brand new\n')
  rmSync(join(root, 'gone.txt'))
  renameSync(join(root, 'ren-old.txt'), join(root, 'ren-new.txt'))
  put(root, 'ren-new.txt', numbered(20, { 12: 'renamed 12' }))
  put(root, 'img.bin', BIN_B)
  const after = (await takeSnapshot(runner, located.repo, store, {})).tree
  return { runner, repo: located.repo, store, root, before, after, copyBefore, copyAfter: copyOf(root) }
}

const read = (dir: string, rel: string): Buffer | undefined => (existsSync(join(dir, rel)) ? readFileSync(join(dir, rel)) : undefined)
const FILES = ['a.txt', 'new.txt', 'gone.txt', 'ren-old.txt', 'ren-new.txt', 'img.bin', 'keep.txt']

test('正向补丁施加到快照前的副本 = 快照后；反向补丁施加到快照后的副本 = 快照前（含二进制、重命名、增删）', async () => {
  const f = await fixture()
  const forward = join(tempDir('patch'), 'forward.patch')
  const r = await writePatch(f.runner, f.repo, f.store, f.before, f.after, 'forward', undefined, forward)
  assert.ok(r.ok)
  assert.equal(r.bytes, readFileSync(forward).byteLength)
  assert.match(readFileSync(forward, 'utf8'), /GIT binary patch/)
  sh(f.copyBefore, ['apply', '--check', forward])
  sh(f.copyBefore, ['apply', forward])
  for (const p of FILES) assert.deepEqual(read(f.copyBefore, p), read(f.root, p), p)

  const reverse = join(tempDir('patch'), 'reverse.patch')
  const rr = await writePatch(f.runner, f.repo, f.store, f.before, f.after, 'reverse', undefined, reverse)
  assert.ok(rr.ok)
  sh(f.copyAfter, ['apply', '--check', reverse])
  sh(f.copyAfter, ['apply', reverse])
  assert.deepEqual(read(f.copyAfter, 'a.txt')?.toString(), numbered(10))
  assert.deepEqual(read(f.copyAfter, 'gone.txt')?.toString(), 'gone\n')
  assert.deepEqual(read(f.copyAfter, 'ren-old.txt')?.toString(), numbered(20))
  assert.equal(read(f.copyAfter, 'ren-new.txt'), undefined)
  assert.equal(read(f.copyAfter, 'new.txt'), undefined)
  assert.deepEqual([...read(f.copyAfter, 'img.bin') ?? []], [...BIN_A])
})

test('按文件导出：只含选中路径，重命名的新路径带上旧路径', async () => {
  const f = await fixture()
  const out = join(tempDir('patch'), 'one.patch')
  const r = await writePatch(f.runner, f.repo, f.store, f.before, f.after, 'forward', ['ren-new.txt'], out)
  assert.ok(r.ok)
  const body = readFileSync(out, 'utf8')
  assert.match(body, /rename from ren-old\.txt/)
  assert.doesNotMatch(body, /a\.txt|img\.bin|new\.txt b|gone\.txt/)
  const target = copyOf(f.copyBefore)
  sh(target, ['apply', out])
  assert.equal(read(target, 'ren-old.txt'), undefined)
  assert.deepEqual(read(target, 'ren-new.txt')?.toString(), numbered(20, { 12: 'renamed 12' }))
  assert.deepEqual(read(target, 'a.txt')?.toString(), numbered(10), '未选中的文件不动')
})

test('补丁超过上限：patch_too_large，列出最大的文件（降序），不留半截文件', async () => {
  const f = await fixture()
  assert.equal(PATCH_MAX_BYTES, 64 * 1024 * 1024)
  const out = join(tempDir('patch'), 'big.patch')
  const r = await writePatch(f.runner, f.repo, f.store, f.before, f.after, 'forward', undefined, out, { maxBytes: 50 })
  assert.equal(r.ok, false)
  assert.ok(!r.ok && r.code === 'patch_too_large')
  assert.ok(!r.ok && r.largest.length > 0 && r.largest.length <= 5)
  const sizes = !r.ok ? r.largest.map(l => l.bytes) : []
  assert.deepEqual(sizes, [...sizes].sort((a, b) => b - a))
  assert.equal(!r.ok && r.largest[0]?.path, 'ren-new.txt')
  assert.equal(existsSync(out), false)
})

test('写补丁途中被取消 / 超时：抛 aborted / timeout，不留半截文件（CODE-019）', async () => {
  const f = await fixture()
  for (const [reason, code] of [[new DOMException('user', 'AbortError'), 'aborted'], [new DOMException('deadline', 'TimeoutError'), 'timeout']] as const) {
    const controller = new AbortController()
    // 包一层真实 runner：落盘的那条命令先写下半截内容、再触发取消，然后照常交给真实 runner（它见到已触发的 signal 即抛）
    const runner: GitRunner = {
      run(args, opts) {
        if (opts.stdoutFile !== undefined) {
          writeFileSync(opts.stdoutFile, 'diff --git a/a.txt b/a.txt\n--- half')
          controller.abort(reason)
        }
        return f.runner.run(args, opts)
      },
    }
    const out = join(tempDir('patch'), 'cancelled.patch')
    await assert.rejects(
      writePatch(runner, f.repo, f.store, f.before, f.after, 'forward', undefined, out, { signal: controller.signal }),
      (e: unknown) => e instanceof SnapshotError && e.code === code,
    )
    assert.equal(existsSync(out), false, `${code}：半截补丁文件已删除`)
  }
})

const flat = (d: FileDiff | undefined): string[] => (d?.kind === 'text' ? d.hunks.flatMap(h => h.lines) : [])

test('恢复预览：当前 → 前快照的 hunk、modifiedSinceAfter；只写选中路径的对象；工作区与 .git 不动', async () => {
  const root = makeRepo({ 'x.txt': numbered(10), 'y.txt': 'y1\n', 'z.txt': 'z1\n' })
  const runner = makeRunner()
  const located = await locateRepo(runner, root)
  assert.ok(located.ok)
  const store = makeStore()
  const before = (await takeSnapshot(runner, located.repo, store, {})).tree
  put(root, 'x.txt', numbered(10, { 3: 'after 3' }))
  put(root, 'y.txt', 'y2\n')
  put(root, 'w.txt', 'added then removed\n')
  const after = (await takeSnapshot(runner, located.repo, store, {})).tree
  // 后快照之后：x 又被改、w 被删、z（未选中）被改
  put(root, 'x.txt', numbered(10, { 3: 'after 3', 8: 'later 8' }))
  rmSync(join(root, 'w.txt'))
  put(root, 'z.txt', 'z-now\n')

  const work = fingerprint(root)
  const objectsBefore = looseObjects(store.objectsDir)
  const preview = await restorePreview(runner, located.repo, store, before, after, ['x.txt', 'y.txt', 'w.txt'])
  const byPath = new Map(preview.map(p => [p.path, p]))
  assert.deepEqual([...byPath.keys()], ['x.txt', 'y.txt', 'w.txt'])
  assert.equal(byPath.get('x.txt')?.modifiedSinceAfter, true)
  for (const l of ['-after 3', '+line 3', '-later 8', '+line 8']) assert.ok(flat(byPath.get('x.txt')?.diff).includes(l), l)
  assert.equal(byPath.get('y.txt')?.modifiedSinceAfter, false)
  assert.deepEqual(byPath.get('y.txt')?.diff, { kind: 'text', coarse: false, hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-y2', '+y1'] }] })
  assert.equal(byPath.get('w.txt')?.modifiedSinceAfter, true, '后快照里有、现在没有')
  assert.deepEqual(byPath.get('w.txt')?.diff, { kind: 'text', coarse: false, hunks: [] }, '现在与前快照都没有：恢复无事可做')

  const added = [...looseObjects(store.objectsDir)].filter(o => !objectsBefore.has(o))
  assert.ok(added.includes(blobIdOf(root, 'x.txt')), '选中路径的当前内容进了私有对象库')
  assert.equal(added.includes(blobIdOf(root, 'z.txt')), false, '未选中路径的当前内容不写对象')
  assert.deepEqual(fingerprint(root), work, '恢复预览不写工作区（含 .git）')
})
