/**
 * F042 FR-010 返修 6b（`FR-006`、`AC-006`；design §4 `projectFileDiff` 返回结构、§5「实现中的补充」diff 形状）——
 * `worktreeLinesOf`：`worktreeDiff` 的 `--unified=0` hunk 按行配对成项目面预览的着色。
 *
 * 每个 hunk 的前 min(旧行数, 新行数) 行标 `mod` 并带被替换的旧行原文（`before`），多出的新行标 `add`，多出的旧行进
 * `deletions`（打在该 hunk 最后一个新行之后）；纯新增 / 纯删除照旧。真实 git 夹具（`worktreeDiff` 经库包 `git()`，#30）
 * 覆盖基线样张那种「新增两行紧挨着修改一行」：应为 +2 ~1，而不是整段 `~`。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { realpathSync } from 'node:fs'

import { locateRepo, worktreeDiff, worktreeLinesOf } from '../src/index.ts'
import type { WorkspaceDiffHunk, WorktreeLineDiff } from '../src/index.ts'
import { makeRepo, makeRunner, makeStore, numbered, put } from './helpers.ts'

/** 真实仓库里改一个文件，取 `worktreeDiff` 再配对。 */
async function linesAfterEdit(before: string, after: string): Promise<WorktreeLineDiff> {
  const root = realpathSync(makeRepo({ 'a.txt': before }))
  put(root, 'a.txt', after)
  const runner = makeRunner()
  const located = await locateRepo(runner, root)
  assert.ok(located.ok)
  const diff = await worktreeDiff(runner, located.repo, makeStore(), { path: 'a.txt' })
  assert.equal(diff.kind, 'text')
  return worktreeLinesOf(diff.kind === 'text' ? diff.hunks : [])
}

const counts = (d: WorktreeLineDiff): string => {
  const add = d.lines.filter(l => l.kind === 'add').length
  const mod = d.lines.filter(l => l.kind === 'mod').length
  const del = d.deletions.reduce((n, x) => n + x.text.split('\n').length, 0)
  return `+${String(add)} ~${String(mod)} −${String(del)}`
}

test('新增两行紧挨着修改一行：+2 ~1，修改行带被替换的旧行原文', async () => {
  // 第 3 行改写，紧接着插两行：git 给一个 -3,1 +3,3 的 hunk
  const after = numbered(6).replace('line 3\n', 'line 3 edited\nnew a\nnew b\n')
  const d = await linesAfterEdit(numbered(6), after)
  assert.equal(counts(d), '+2 ~1 −0')
  assert.deepEqual(d.lines, [
    { kind: 'mod', line: 3, before: 'line 3' },
    { kind: 'add', line: 4 },
    { kind: 'add', line: 5 },
  ])
  assert.deepEqual(d.deletions, [])
})

test('旧行多于新行：前面配对为修改，多出的旧行进 deletions，打在该 hunk 最后一个新行之后', async () => {
  // 第 2–4 行换成一行
  const after = numbered(6).replace('line 2\nline 3\nline 4\n', 'two to four\n')
  const d = await linesAfterEdit(numbered(6), after)
  assert.equal(counts(d), '+0 ~1 −2')
  assert.deepEqual(d.lines, [{ kind: 'mod', line: 2, before: 'line 2' }])
  assert.deepEqual(d.deletions, [{ afterLine: 2, text: 'line 3\nline 4' }])
})

test('纯新增、纯删除、等量替换照旧；一次 diff 里多个 hunk 各自配对', async () => {
  const lines = numbered(10).split('\n')
  lines.splice(1, 1, 'line 2 edited') // 第 2 行等量替换
  lines.splice(4, 2) // 删第 5、6 行
  lines.splice(7, 0, 'inserted A', 'inserted B') // 原第 9 行前插两行
  const d = await linesAfterEdit(numbered(10), lines.join('\n'))
  assert.deepEqual(d.lines, [
    { kind: 'mod', line: 2, before: 'line 2' },
    { kind: 'add', line: 8 },
    { kind: 'add', line: 9 },
  ])
  assert.deepEqual(d.deletions, [{ afterLine: 4, text: 'line 5\nline 6' }])
})

test('纯函数：不看上下文行、不看「\\ No newline」标记；新旧行数为 0 的 hunk 按位置落点', () => {
  const hunks: WorkspaceDiffHunk[] = [
    { oldStart: 0, oldLines: 0, newStart: 1, newLines: 1, lines: ['+head'] },
    { oldStart: 4, oldLines: 2, newStart: 5, newLines: 3, lines: ['-o1', '-o2', '+n1', '+n2', '+n3'] },
    { oldStart: 9, oldLines: 1, newStart: 10, newLines: 0, lines: ['-gone'] },
  ]
  assert.deepEqual(worktreeLinesOf(hunks), {
    lines: [
      { kind: 'add', line: 1 },
      { kind: 'mod', line: 5, before: 'o1' },
      { kind: 'mod', line: 6, before: 'o2' },
      { kind: 'add', line: 7 },
    ],
    deletions: [{ afterLine: 10, text: 'gone' }],
  })
})
