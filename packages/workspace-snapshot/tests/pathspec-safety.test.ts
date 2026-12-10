/**
 * F015 T007 / design §7「浏览器与成员给的路径：白名单 + `--` + `GIT_LITERAL_PATHSPECS=1`」（静默失效清单新增候选第 3 条的
 * `-` 开头路径夹具）。文件名本身就是 `-n`、`--all`、`:(top)x`、`:!y`、`*.txt`：它们必须只指自己——不被当作选项、
 * 不触发 pathspec magic、不按通配展开；过不了 `normalizeRelPath` 的路径从不进命令行。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { fileDiff, listChanges, locateRepo, restorePreview, SnapshotError, takeSnapshot, treeEntry, writePatch } from '../src/index.ts'
import { makeRepo, makeRunner, makeStore, put, tempDir } from './helpers.ts'

const NAMES = ['-n', '--all', ':(top)x', ':!y', '*.txt', 'plain.txt', 'x', 'y']

async function fixture() {
  const root = makeRepo(Object.fromEntries(NAMES.map(n => [n, `${n} v1\n`])))
  const runner = makeRunner()
  const located = await locateRepo(runner, root)
  assert.ok(located.ok)
  const store = makeStore()
  const before = (await takeSnapshot(runner, located.repo, store, {})).tree
  for (const n of NAMES) put(root, n, `${n} v2\n`)
  const after = (await takeSnapshot(runner, located.repo, store, {})).tree
  return { root, runner, repo: located.repo, store, before, after }
}

test('特殊文件名只指自己：变更清单、fileDiff、treeEntry', async () => {
  const f = await fixture()
  const s = await listChanges(f.runner, f.repo, f.store, f.before, f.after)
  assert.deepEqual(s.files.map(x => x.path).sort(), [...NAMES].sort())
  for (const n of NAMES) {
    const d = await fileDiff(f.runner, f.repo, f.store, f.before, f.after, n)
    assert.deepEqual(d, { kind: 'text', coarse: false, hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: [`-${n} v1`, `+${n} v2`] }] }, n)
    const e = await treeEntry(f.runner, f.repo, f.store, f.after, n)
    assert.equal(e?.size, Buffer.byteLength(`${n} v2\n`), n)
  }
  assert.equal(await treeEntry(f.runner, f.repo, f.store, f.after, ':(top)'), undefined, '不当作「仓库根」magic')
  assert.equal(await treeEntry(f.runner, f.repo, f.store, f.after, ':/'), undefined)
  assert.equal(await treeEntry(f.runner, f.repo, f.store, f.after, '*'), undefined, '不按通配展开')
})

test('特殊文件名只指自己：按文件导出补丁、恢复预览与限定路径的快照', async () => {
  const f = await fixture()
  for (const n of ['-n', '--all', ':!y', '*.txt', ':(top)x']) {
    const out = join(tempDir('patch'), 'p.patch')
    const r = await writePatch(f.runner, f.repo, f.store, f.before, f.after, 'forward', [n], out)
    assert.ok(r.ok, n)
    const files = [...readFileSync(out, 'utf8').matchAll(/^diff --git a\/(.*) b\//gm)].map(m => m[1])
    assert.deepEqual(files, [n], n)
  }
  const preview = await restorePreview(f.runner, f.repo, f.store, f.before, f.after, [':!y'])
  assert.deepEqual(preview.map(p => p.path), [':!y'])
  const limited = (await takeSnapshot(f.runner, f.repo, f.store, { seedTree: f.before, paths: ['-n', '*.txt'] })).tree
  const changed = await listChanges(f.runner, f.repo, f.store, f.before, limited)
  assert.deepEqual(changed.files.map(x => x.path).sort(), ['*.txt', '-n'])
})

test('非法路径从不进命令行：invalid_path', async () => {
  const f = await fixture()
  const invalid = (e: unknown) => e instanceof SnapshotError && e.code === 'invalid_path'
  for (const bad of ['../x', '/etc/passwd', '', 'a\0b']) {
    await assert.rejects(fileDiff(f.runner, f.repo, f.store, f.before, f.after, bad), invalid, JSON.stringify(bad))
    await assert.rejects(treeEntry(f.runner, f.repo, f.store, f.after, bad), invalid, JSON.stringify(bad))
    await assert.rejects(writePatch(f.runner, f.repo, f.store, f.before, f.after, 'forward', [bad], join(tempDir('p'), 'x.patch')), invalid, JSON.stringify(bad))
    await assert.rejects(restorePreview(f.runner, f.repo, f.store, f.before, f.after, [bad]), invalid, JSON.stringify(bad))
    await assert.rejects(takeSnapshot(f.runner, f.repo, f.store, { paths: [bad] }), invalid, JSON.stringify(bad))
  }
  await assert.rejects(fileDiff(f.runner, f.repo, f.store, '--all', f.after, 'x'), (e: unknown) => e instanceof SnapshotError && e.code === 'git_failed', '树 id 不是 hex 即拒绝')
})
