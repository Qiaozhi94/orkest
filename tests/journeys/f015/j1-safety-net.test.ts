/**
 * T101 [TEST] · 旅程 J1 安全网（spec US-001 / US-002；AC-001、AC-003、AC-004；NFR-003）。
 *
 * 用户的夹具 Git 仓库里先有未提交改动（改了已跟踪的 README.md、多一个未跟踪的 scratch.txt）→ 经 Core 派一次「实现」，
 * 快照后端是生产装配（`ctx.subprocess` = 真实 dsh-subprocess-local，对象库在隔离 DSH_HOME 下）→ 替身成员改两个文件、新建一个 →
 * 轮次结束 → 资源视图「变更」区（浏览器 Remote `orkestWorkspace`）只列这三项、差异带行号；导出的反向补丁在工作树副本上
 * `git apply --check` 通过、应用后回到派工前内容，正向补丁再应用回来；用户之后手改其中一个文件 → 恢复预览标注「派工结束后又被改过」。
 * 全程：用户 `.git` 的文件集合与内容哈希不变（不比 mtime）；Orkest 不写工作树（补丁、预览前后工作树指纹不变）。
 *
 * 执行：`npm run build:core-service && node --test tests/journeys/f015/j1-safety-net.test.ts`
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

import type { RestorePreviewFileView, WorkspaceChangeSet } from '@qiaozhi/orkest-contracts'

import { createHarness, fingerprint, git, put } from './harness.ts'

const FILES = {
  'README.md': '# 项目\n\n用户写的说明。\n',
  'src/a.ts': 'export const a = 1\nexport const keep = true\n',
  'src/b.ts': 'export function b() {\n  return 1\n}\n',
}

interface WorkspaceRemote {
  listChangeSets(input: { taskId: string }): Promise<readonly WorkspaceChangeSet[] | { ok: false; code: string }>
  diff(input: { executionId: string; path: string }): Promise<unknown>
  restorePreview(input: { executionId: string; paths: readonly string[] }): Promise<readonly RestorePreviewFileView[] | { ok: false; code: string }>
  patch(input: { executionId: string; direction: 'forward' | 'reverse'; paths?: readonly string[] }): Promise<{ ok: true; text: string } | { ok: false; code: string }>
}

/** 在仓库外的目录上跑 `git apply`（不进用户仓库，免得测试自己的 git 动了用户 .git）。 */
function apply(dir: string, patchFile: string, check: boolean): { status: number | null; stderr: string } {
  const r = spawnSync('git', ['apply', ...(check ? ['--check'] : []), patchFile], { cwd: dir, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } })
  return { status: r.status, stderr: r.stderr }
}

test('J1 安全网：派工变更只含成员改动；补丁可 git apply；恢复预览带「又被改过」标注；用户 .git 与工作树不被 Orkest 写', async t => {
  const h = await createHarness({ files: FILES })
  try {
    // 用户在派工前已有的未提交改动（不得进入本次变更清单）
    put(h.repo, 'README.md', '# 项目\n\n用户写的说明。\n用户还没提交的一行。\n')
    put(h.repo, 'scratch.txt', '用户的草稿\n')
    const gitBefore = fingerprint(join(h.repo, '.git'))

    const { task, room } = await h.task('F015 J1 安全网')
    const { exec } = await h.send(room.room_id, '@codex 实现 a / b 的改动并加上 c')
    assert.equal(h.snapshotRow(exec.execution_id)?.state, 'before_ok', '交给执行器时前快照已完成（工作区是 Git 仓库）')

    // 成员干活：改两个、新建一个
    put(h.repo, 'src/a.ts', 'export const a = 2\nexport const keep = true\nexport const a2 = 3\n')
    put(h.repo, 'src/b.ts', 'export function b() {\n  return 2\n}\n')
    put(h.repo, 'src/c.ts', 'export const c = 1\n')
    const treeAfterMember = fingerprint(h.repo, ['.git'])
    await h.finishTurn(room.room_id, exec)
    const row = await h.settled(exec.execution_id, 'ok')
    assert.ok(row.before_tree !== undefined && row.after_tree !== undefined, '前后快照都有树 id')

    const remote = h.service<WorkspaceRemote>('orkestWorkspaceRemote')
    assert.ok(remote !== undefined, 'Core 注册了浏览器读接口 orkestWorkspace')

    await t.test('变更清单只列成员的三项；用户此前的未提交改动不在其中；差异带新旧行号（AC-003）', async () => {
      const sets = await remote.listChangeSets({ taskId: task.task_id })
      assert.ok(Array.isArray(sets), JSON.stringify(sets))
      const set = (sets as readonly WorkspaceChangeSet[]).find(s => s.execution_id === exec.execution_id)
      assert.ok(set, '本次派工有一组变更')
      assert.equal(set.state, 'ok')
      assert.deepEqual(set.overlaps, [], '同一工作区没有其它执行，不标重叠')
      assert.deepEqual(set.files.map(f => [f.path, f.status]).sort(), [['src/a.ts', 'modified'], ['src/b.ts', 'modified'], ['src/c.ts', 'added']])
      assert.equal(set.total, 3)
      const a = set.files.find(f => f.path === 'src/a.ts')!
      assert.deepEqual([a.added, a.deleted], [2, 1], 'a.ts：+2 −1')
      const diff = await remote.diff({ executionId: exec.execution_id, path: 'src/a.ts' }) as { kind: string; hunks: { oldStart: number; newStart: number; lines: string[] }[] }
      assert.equal(diff.kind, 'text')
      assert.deepEqual([diff.hunks[0]!.oldStart, diff.hunks[0]!.newStart], [1, 1])
      assert.ok(diff.hunks[0]!.lines.includes('-export const a = 1') && diff.hunks[0]!.lines.includes('+export const a = 2'), JSON.stringify(diff.hunks))
      const blocked = await remote.diff({ executionId: exec.execution_id, path: 'README.md' }) as { code?: string }
      assert.equal(blocked.code, 'path_not_in_change_set', '用户自己的改动不在白名单里')
    })

    await t.test('反向补丁 git apply --check 通过，应用后回到派工前；正向补丁再应用回来（AC-004）', async () => {
      const reverse = await remote.patch({ executionId: exec.execution_id, direction: 'reverse' })
      const forward = await remote.patch({ executionId: exec.execution_id, direction: 'forward' })
      assert.ok(reverse.ok && forward.ok, JSON.stringify([reverse, forward]))
      const copy = join(h.home, 'apply-copy')
      const gitDir = join(h.repo, '.git')
      cpSync(h.repo, copy, { recursive: true, filter: src => src !== gitDir && !src.startsWith(`${gitDir}/`) })
      writeFileSync(join(h.home, 'reverse.patch'), reverse.text)
      writeFileSync(join(h.home, 'forward.patch'), forward.text)
      const check = apply(copy, join(h.home, 'reverse.patch'), true)
      assert.equal(check.status, 0, `git apply --check 反向补丁：${check.stderr}`)
      assert.equal(apply(copy, join(h.home, 'reverse.patch'), false).status, 0)
      assert.equal(readFileSync(join(copy, 'src/a.ts'), 'utf8'), FILES['src/a.ts'])
      assert.equal(readFileSync(join(copy, 'src/b.ts'), 'utf8'), FILES['src/b.ts'])
      assert.equal(existsSync(join(copy, 'src/c.ts')), false, '新增文件被反向补丁删掉')
      assert.match(readFileSync(join(copy, 'README.md'), 'utf8'), /用户还没提交的一行/u, '用户自己的未提交改动不受补丁影响')
      const again = apply(copy, join(h.home, 'forward.patch'), true)
      assert.equal(again.status, 0, `git apply --check 正向补丁：${again.stderr}`)
      rmSync(copy, { recursive: true, force: true })
      assert.deepEqual(fingerprint(h.repo, ['.git']), treeAfterMember, 'Orkest 导出补丁不写工作树')
    })

    await t.test('用户之后手改 a.ts：恢复预览标「派工结束后又被改过」，b.ts 不标；工作树不变（AC-004 / US-002）', async () => {
      put(h.repo, 'src/a.ts', 'export const a = 2\nexport const keep = true\nexport const a2 = 3\n// 用户事后加的一行\n')
      const treeBefore = fingerprint(h.repo, ['.git'])
      const preview = await remote.restorePreview({ executionId: exec.execution_id, paths: ['src/a.ts', 'src/b.ts'] })
      assert.ok(Array.isArray(preview), JSON.stringify(preview))
      const byPath = new Map((preview as readonly RestorePreviewFileView[]).map(p => [p.path, p]))
      assert.equal(byPath.get('src/a.ts')?.modifiedSinceAfter, true)
      assert.equal(byPath.get('src/b.ts')?.modifiedSinceAfter, false)
      const aDiff = byPath.get('src/a.ts')!.diff as { kind: string; hunks: { lines: string[] }[] }
      assert.equal(aDiff.kind, 'text')
      const lines = aDiff.hunks.flatMap(x => x.lines)
      assert.ok(lines.includes('-// 用户事后加的一行') && lines.includes('+export const a = 1'), `当前内容 → 前快照内容：${JSON.stringify(lines)}`)
      assert.deepEqual(fingerprint(h.repo, ['.git']), treeBefore, '恢复预览不写工作树')
    })

    await t.test('全程用户 .git 的文件集合与内容哈希不变；快照对象落在 DSH_HOME 下的 Orkest 自有对象库（AC-001 / DR-006）', () => {
      assert.deepEqual(fingerprint(join(h.repo, '.git')), gitBefore)
      assert.ok(existsSync(h.snapshotRoot) && readdirSync(h.snapshotRoot).length > 0, `对象库在 ${h.snapshotRoot}`)
    })
  } finally { await h.close() }
})

test('J1.2 用户仓库开了 split index、带 clean 过滤器：派工前后用户 .git 文件集合与内容哈希仍不变，变更清单照常（AC-001 / NFR-003）', async () => {
  const h = await createHarness({ files: { 'src/a.ts': 'export const a = 1\n', '.gitattributes': '*.dat filter=fakelfs\n', 'x.dat': 'payload\n' } })
  try {
    // 用户仓库配置：split index + 一个会写 .git 的「假 lfs」clean 过滤器（命令级覆盖必须挡住它，design §4）
    git(h.repo, ['config', 'core.splitIndex', 'true'])
    git(h.repo, ['update-index', '--split-index'])
    git(h.repo, ['config', 'filter.fakelfs.clean', `sh -c 'cat; date >> "$(git rev-parse --git-dir)/fakelfs-was-here"'`])
    git(h.repo, ['config', 'filter.fakelfs.required', 'true'])
    const gitBefore = fingerprint(join(h.repo, '.git'))
    const { task, room } = await h.task('F015 J1.2 split index')
    const { exec } = await h.send(room.room_id, '@codex 改 a 与 x.dat')
    put(h.repo, 'src/a.ts', 'export const a = 2\n')
    put(h.repo, 'x.dat', 'payload v2\n')
    await h.finishTurn(room.room_id, exec)
    await h.settled(exec.execution_id, 'ok')
    const remote = h.service<WorkspaceRemote>('orkestWorkspaceRemote')!
    const sets = await remote.listChangeSets({ taskId: task.task_id }) as readonly WorkspaceChangeSet[]
    assert.deepEqual(sets.find(s => s.execution_id === exec.execution_id)?.files.map(f => f.path).sort(), ['src/a.ts', 'x.dat'])
    const after = fingerprint(join(h.repo, '.git'))
    assert.equal(after.has('fakelfs-was-here'), false, 'clean 过滤器没有被快照触发')
    assert.deepEqual([...after.keys()].filter(k => k.startsWith('sharedindex.')), [...gitBefore.keys()].filter(k => k.startsWith('sharedindex.')), '没有新的 sharedindex.*')
    assert.deepEqual(after, gitBefore)
  } finally { await h.close() }
})
