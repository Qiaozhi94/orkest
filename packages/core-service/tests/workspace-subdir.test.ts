/**
 * F015-CODE-002：工作区是仓库子目录时的路径基准（contracts `WorkspaceChangedFile`：一律相对工作区；工作区外以 `../` 开头并带
 * outsideWorkspace）。真实 git：仓库根下 `pkg/` 是工作区，成员改了 `pkg/a.md`（工作区内）与仓库根的 `other.md`（工作区外）。
 * - 变更清单给 `a.md` 与 `../other.md`（后者标 outsideWorkspace）；
 * - diff / patch / restorePreview 按清单里的工作区相对路径都能用（不再拼两次 workdir_rel）；
 * - readFile / revisionDiff 按交付件的工作区相对路径读得到；
 * - 交付件结算按工作区相对路径在后快照树里找到文件（origin snapshot）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { Context } from '@deepseek-ai/cordis'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import { executionIdOf, handoffSuggestionIdOf } from '@qiaozhi/orkest-core-domain'

import { createGitSnapshotBackend } from '../src/workspace-git-backend.ts'
import { WorkspaceReader } from '../src/workspace-read.ts'
import { createDeclaredSettler } from '../src/workspace-settle.ts'
import { WorkspaceSnapshots } from '../src/workspace-snapshots.ts'
import { makeRepo, tempDir } from '../../workspace-snapshot/tests/helpers.ts'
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

test('子目录工作区：清单、差异、补丁、恢复预览、读文件与交付件结算都按工作区相对路径', async () => {
  const repo = makeRepo({ 'pkg/a.md': '# a\n', 'other.md': 'x\n' })
  const workspace = join(repo, 'pkg')
  const backend = createGitSnapshotBackend({ subprocess: new LocalSubprocessRuntime(new Context()) as never, snapshotRoot: tempDir('snaproot-sub') })
  const h = await dispatchHarness({
    snapshots: deps => new WorkspaceSnapshots({
      ...deps, fallbackWorkspace: workspace, backend: () => backend,
      settleDeclared: createDeclaredSettler({ store: deps.store, now: deps.now, fallbackWorkspace: workspace, backend: () => backend, attachments: () => undefined }),
    }),
  })
  await attachProject(h, workspace)
  try {
    const { dispatchId, executionId, sessionId } = await h.dispatched()
    writeFileSync(join(workspace, 'a.md'), '# a\n\n第二段\n')
    mkdirSync(join(workspace, 'docs'), { recursive: true })
    writeFileSync(join(workspace, 'docs', 'plan.md'), '计划\n')
    writeFileSync(join(repo, 'other.md'), 'y\n')
    await h.f.store.put('handoff_suggestions', {
      id: handoffSuggestionIdOf(executionIdOf(dispatchId), 1), dispatch_id: dispatchId, execution_id: executionId, call_seq: 1, args: {}, verdict: 'accepted', reasons: [],
      observed_via: 'callback', created_at: h.f.now(), declared_outputs: { accepted: [{ path: 'docs/plan.md' }], rejected: [] },
    })
    await h.emit(sessionId, { kind: 'turn_completed', ...at(5) })
    await h.snapshots?.idle()
    assert.equal(h.f.store.get('workspace_snapshots', executionId)?.workdir_rel, 'pkg')

    const reader = new WorkspaceReader({ store: h.f.store, fallbackWorkspace: workspace, backend: () => backend })
    const sets = await reader.listChangeSets(h.task.task_id)
    assert.ok(Array.isArray(sets))
    const files = (sets as readonly { files: readonly { path: string; outsideWorkspace?: true }[] }[])[0]!.files
    assert.deepEqual(files.map(f => [f.path, f.outsideWorkspace === true]).sort(), [['../other.md', true], ['a.md', false], ['docs/plan.md', false]], '清单按工作区相对路径给出，工作区外以 ../ 开头')

    for (const p of ['a.md', '../other.md']) {
      const d = await reader.diff(executionId, p)
      assert.ok('kind' in d && d.kind === 'text' && d.hunks.length > 0, `diff(${p}) 按清单路径可用：${JSON.stringify(d)}`)
    }
    const patch = await reader.patch(executionId, 'reverse', ['a.md'], join(tempDir('patch-sub'), 'r.patch'))
    assert.ok('ok' in patch && patch.ok, `patch 按清单路径可用：${JSON.stringify(patch)}`)
    const preview = await reader.restorePreview(executionId, ['a.md'])
    assert.ok(Array.isArray(preview) && preview[0]?.path === 'a.md', `restorePreview 返回工作区相对路径：${JSON.stringify(preview)}`)
    const read = await reader.readFile(executionId, 'docs/plan.md')
    assert.ok('bytes' in read && Buffer.from(read.bytes).toString() === '计划\n')
    const results = h.f.store.get('workspace_snapshots', executionId)?.declared_results
    assert.deepEqual(results?.map(r => [r.path, r.origin]), [['docs/plan.md', 'snapshot']])
  } finally { await h.f.close() }
})
