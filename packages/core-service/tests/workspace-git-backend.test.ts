/**
 * F015：真实 git 后端的端到端（spec FR-001 / FR-002 / FR-006 / NFR-003；AC-001 / AC-003 / AC-007；静默失效候选 1）。
 *
 * 用真实 `LocalSubprocessRuntime` + 库包 + 临时仓库，走一遍派工：用户先有未提交改动 → 派工（前快照）→ 「成员」改两个文件、
 * 新建一个、声明一个被忽略的构建产物 → 轮次结束（后快照 + 交付件结算）。断言：
 * - 用户仓库 `.git` 的文件集合与内容哈希前后一致（不比 mtime，DQ-002）；工作区文件只有成员自己的改动；
 * - 变更清单只含本次的三个文件，用户此前的未提交改动不在其中；差异带行号；
 * - 声明的被忽略文件走 capture（快照覆盖范围外），树里的文件走 snapshot。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { Context } from '@deepseek-ai/cordis'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import { executionIdOf, handoffSuggestionIdOf } from '@qiaozhi/orkest-core-domain'

import { createGitSnapshotBackend } from '../src/workspace-git-backend.ts'
import { WorkspaceReader } from '../src/workspace-read.ts'
import { createDeclaredSettler } from '../src/workspace-settle.ts'
import { WorkspaceSnapshots } from '../src/workspace-snapshots.ts'
import { fingerprint, makeRepo, put, tempDir } from '../../workspace-snapshot/tests/helpers.ts'
import { ProjectService } from '../src/project-service.ts'
import { TaskService } from '../src/logic.ts'
import { at, dispatchHarness } from './support/dispatch-harness.ts'


/** F043：无项目任务改走草稿目录；这里测的是 git 快照本身，把任务挂到主目录为 {@link dir} 的项目上（交付前、未锁定）。 */
async function attachProject(h: Awaited<ReturnType<typeof dispatchHarness>>, dir: string): Promise<void> {
  const projects = new ProjectService({ store: h.f.store, now: h.f.now, inDispatchQueue: h.dispatch.lifecycleHost.inQueue })
  const made = await projects.createProject({ title: '快照', path: dir, idempotencyKey: 'p-snap' })
  if ('ok' in made) throw new Error(made.message)
  const moved = await new TaskService(h.f).setProject({ taskId: h.task.task_id, projectId: made.project_id }, h.dispatch.lifecycleHost.inQueue)
  if ('ok' in moved && (moved as { ok: boolean }).ok === false) throw new Error('setProject 被拒')
}

test('真实 git：派工前后快照不动用户 .git；清单只含成员改动；交付件 snapshot / capture 两种来源', async () => {
  const repo = makeRepo({ 'src/a.ts': 'export const a = 1\n', 'src/b.ts': 'export const b = 1\n', '.gitignore': 'dist/\n' })
  put(repo, 'notes.md', '用户自己的草稿\n') // 派工前已有的未提交改动
  const gitBefore = fingerprint(join(repo, '.git'))
  const backend = createGitSnapshotBackend({ subprocess: new LocalSubprocessRuntime(new Context()) as never, snapshotRoot: tempDir('snaproot') })
  const saved: string[] = []
  const attachments = {
    async saveFileStream(input: { data: AsyncIterable<Uint8Array>; name?: string }) {
      const chunks: Buffer[] = []
      for await (const c of input.data) chunks.push(Buffer.from(c))
      saved.push(Buffer.concat(chunks).toString())
      return { attachmentId: `sha256:${'0'.repeat(64)}`, name: input.name ?? 'f', bytes: Buffer.concat(chunks).length }
    },
  }
  const h = await dispatchHarness({
    snapshots: deps => new WorkspaceSnapshots({
      ...deps, fallbackWorkspace: repo, backend: () => backend,
      settleDeclared: createDeclaredSettler({ store: deps.store, now: deps.now, fallbackWorkspace: repo, backend: () => backend, attachments: () => attachments }),
    }),
  })
  await attachProject(h, repo)
  try {
    const { dispatchId, executionId, sessionId } = await h.dispatched()
    assert.equal(h.f.store.get('workspace_snapshots', executionId)?.state, 'before_ok')
    // 「成员」干活：改 a、删 b、新建 c、生成被忽略的构建产物，并声明两个交付件。
    writeFileSync(join(repo, 'src/a.ts'), 'export const a = 2\nexport const a2 = 3\n')
    unlinkSync(join(repo, 'src/b.ts'))
    put(repo, 'src/c.ts', 'export const c = 1\n')
    put(repo, 'dist/report.html', '<h1>报告</h1>\n')
    await h.f.store.put('handoff_suggestions', {
      id: handoffSuggestionIdOf(executionIdOf(dispatchId), 1), dispatch_id: dispatchId, execution_id: executionId, call_seq: 1, args: {}, verdict: 'accepted', reasons: [],
      observed_via: 'callback', created_at: h.f.now(), declared_outputs: { accepted: [{ path: 'src/c.ts' }, { path: 'dist/report.html' }], rejected: [] },
    })
    await h.emit(sessionId, { kind: 'turn_completed', ...at(5) })
    await h.snapshots?.idle()

    const row = h.f.store.get('workspace_snapshots', executionId)
    assert.equal(row?.state, 'ok')
    const reader = new WorkspaceReader({ store: h.f.store, fallbackWorkspace: repo, backend: () => backend })
    const sets = await reader.listChangeSets(h.task.task_id)
    assert.ok(Array.isArray(sets))
    const files = (sets as readonly { files: readonly { path: string; status: string }[] }[])[0]!.files
    assert.deepEqual(files.map(f => [f.path, f.status]).sort(), [['src/a.ts', 'modified'], ['src/b.ts', 'deleted'], ['src/c.ts', 'added']], '用户此前的 notes.md 不在清单里；被忽略的 dist/ 不在清单里')
    const diff = await reader.diff(executionId, 'src/a.ts')
    assert.ok('kind' in diff && diff.kind === 'text' && diff.hunks[0]!.oldStart === 1 && diff.hunks[0]!.newStart === 1)
    const blocked = await reader.diff(executionId, 'notes.md')
    assert.equal('code' in blocked ? blocked.code : undefined, 'path_not_in_change_set')

    const results = row?.declared_results ?? []
    assert.deepEqual(results.map(r => [r.path, r.origin]), [['src/c.ts', 'snapshot'], ['dist/report.html', 'capture']])
    assert.deepEqual(saved, ['<h1>报告</h1>\n'], '只有覆盖范围外的文件在终态时读盘落存')
    const read = await reader.readFile(executionId, 'src/c.ts')
    assert.equal('bytes' in read ? Buffer.from(read.bytes).toString() : undefined, 'export const c = 1\n')

    assert.deepEqual(fingerprint(join(repo, '.git')), gitBefore, '用户 .git 的文件集合与内容前后一致（不比 mtime）')
    assert.equal(readFileSync(join(repo, 'notes.md'), 'utf8'), '用户自己的草稿\n', 'Orkest 不写工作区')
  } finally { await h.f.close() }
})
