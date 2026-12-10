/**
 * F042 T013（`FR-006`、`AC-006`）—— 项目面只读 git 信息的纯模型：左栏副行、树改动标记、预览着色与删除标记、限并发读取。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { GIT_COPY, codeRowsOf, diffSummaryOf, gitLineOf, runLimited, treeMarksOf } from '../src/client/views/project/project-git-model.ts'

const status = (over: Record<string, unknown> = {}) => ({ branch: 'main', unborn: false, repoRootAbove: false, changed: [], count: 3, truncated: false, ...over }) as never

test('左栏副行：分支 · N 个改动；仓库在上级写明；尚无提交；超时写原因；不是仓库 / 没有 git 不显示', () => {
  assert.deepEqual(gitLineOf(status()), { kind: 'ok', text: 'main · 3 个改动' })
  assert.deepEqual(gitLineOf(status({ repoRootAbove: true, count: 1 })), { kind: 'above', text: 'main · 1 个改动（仓库在上级目录）' })
  assert.equal(gitLineOf(status({ unborn: true, branch: 'main' }))?.text, '尚无提交')
  assert.match(gitLineOf(status({ branch: null }))?.text ?? '', /分离的 HEAD/u)
  assert.deepEqual(gitLineOf({ ok: false, code: 'timeout', message: 'git 读取超时' } as never), { kind: 'timeout', text: 'git 读取超时' })
  for (const code of ['not_a_repo', 'git_unavailable', 'root_unavailable', 'repo_not_found']) assert.equal(gitLineOf({ ok: false, code, message: 'x' } as never), undefined, code)
  assert.equal(gitLineOf(undefined), undefined)
})

test('树标记：文件 A / M / D / U，祖先目录打点；已删除文件只让祖先打点（树按磁盘列）', () => {
  const marks = treeMarksOf([
    { path: 'src/mod.ts', kind: 'modified' }, { path: 'src/added.ts', kind: 'added' }, { path: 'src/deep/gone.ts', kind: 'deleted' },
    { path: 'notes/todo.txt', kind: 'untracked' }, { path: 'top.md', kind: 'modified' },
  ])
  assert.equal(marks.get('src/mod.ts'), 'M')
  assert.equal(marks.get('src/added.ts'), 'A')
  assert.equal(marks.get('src/deep/gone.ts'), 'D')
  assert.equal(marks.get('notes/todo.txt'), 'U')
  assert.equal(marks.get('src'), 'dot')
  assert.equal(marks.get('src/deep'), 'dot')
  assert.equal(marks.get('notes'), 'dot')
  assert.equal(marks.get('top.md'), 'M')
  assert.equal(marks.has(''), false)
})

test('源码视图：新增 / 修改行着色，删除标记打在 afterLine 之后（0 = 文件开头），悬停内容是被删原文', () => {
  const content = ['a', 'b changed', 'c', 'new', 'd'].join('\n') + '\n'
  const rows = codeRowsOf(content, { lines: [{ kind: 'mod', line: 2, before: 'b' }, { kind: 'add', line: 4 }], deletions: [{ afterLine: 0, text: 'head' }, { afterLine: 5, text: 'x\ny' }] })
  assert.deepEqual(rows.map(r => (r.type === 'line' ? `${String(r.n)}${r.diff ?? ''}` : `del@${String(r.afterLine)}:${String(r.count)}`)), ['del@0:1', '1', '2mod', '3', '4add', '5', 'del@5:2'])
  // FR-010 返修 6b：修改行带被替换的旧行，悬停写「修改前：…」
  const mod = rows.find(r => r.type === 'line' && r.diff === 'mod')
  assert.equal(mod?.type === 'line' ? mod.before : undefined, 'b')
  assert.equal(GIT_COPY.modBefore('b'), '修改前：b')
  const del = rows.at(-1)
  assert.equal(del?.type === 'deleted' ? del.text : '', 'x\ny')
  assert.deepEqual(codeRowsOf('a\nb\n').map(r => r.type), ['line', 'line'], '没有 diff 照常按行')
  assert.equal(diffSummaryOf({ lines: [{ kind: 'add', line: 1 }, { kind: 'mod', line: 2, before: 'p' }], deletions: [{ afterLine: 2, text: 'p\nq' }] }), '未提交：+1 ~1 −2')
  assert.equal(diffSummaryOf({ lines: [], deletions: [] }), undefined)
})

test('逐个读取，同时最多 2 个；单个失败不影响其它', async () => {
  let running = 0
  let peak = 0
  const done: number[] = []
  const jobs = [0, 1, 2, 3, 4].map(i => async () => {
    running++; peak = Math.max(peak, running)
    await new Promise(r => setTimeout(r, 5))
    running--
    if (i === 2) throw new Error('boom')
    done.push(i)
  })
  await runLimited(jobs, 2)
  assert.equal(peak, 2)
  assert.deepEqual(done.sort(), [0, 1, 3, 4])
})
