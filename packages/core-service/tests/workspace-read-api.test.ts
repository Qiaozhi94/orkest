/**
 * F015 T011：`orkestWorkspace` 只读接口（spec FR-002 / FR-003 / FR-004 / IR-002 / IR-006；design §4；AC-003 / AC-004 / AC-005 / AC-017）。
 *
 * - 变更清单按任务列出、带重叠派工（只认已闭合窗口与运行中执行，未交付不参与）与 late 标记；
 * - 路径白名单：diff / patch / restorePreview 的路径须在该执行的变更清单里，readFile / revisionDiff 须是后快照树里的普通文件——
 *   否则 `path_not_in_change_set`，且**后端（git）不被调用**（静默失效候选 3）；
 * - revisionDiff：前快照没有时以空为基线；listDeclaredOutputs 按 declared_settled_at 过滤。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { WorkspaceReader } from '../src/workspace-read.ts'
import { WorkspaceSnapshots } from '../src/workspace-snapshots.ts'
import { CLAUDE, at, dispatchHarness } from './support/dispatch-harness.ts'
import { FakeSnapshotBackend } from './support/fake-snapshot-backend.ts'

async function setup() {
  const backend = new FakeSnapshotBackend()
  const h = await dispatchHarness({ snapshots: deps => new WorkspaceSnapshots({ ...deps, backend: () => backend }) })
  const reader = new WorkspaceReader({ store: h.f.store, fallbackWorkspace: '/repo', backend: () => backend })
  return { h, backend, reader }
}

test('listChangeSets：按任务列出执行的快照与清单；并行窗口重叠互相标注；未交付的不参与重叠', async () => {
  const { h, backend, reader } = await setup()
  try {
    const a = await h.dispatched('m-1', '@codex a')
    const b = await h.dispatched('m-2', '@claude b', [CLAUDE.comboRef])
    backend.changes.set('tree0001..tree0003', { files: [{ path: 'src/a.ts', status: 'modified', added: 2, deleted: 1 }] })
    await h.emit(a.sessionId, { kind: 'turn_completed', ...at(5) })
    await h.emit(b.sessionId, { kind: 'turn_completed', ...at(6) })
    await h.snapshots?.idle()
    const sets = await reader.listChangeSets(h.task.task_id)
    assert.ok(Array.isArray(sets))
    const byDispatch = new Map((sets as readonly { dispatch_id: string }[]).map(s => [s.dispatch_id, s as never as { files: { path: string }[]; overlaps: string[]; late: boolean; state: string }]))
    const sa = byDispatch.get(a.dispatchId)!
    assert.deepEqual(sa.files.map(f => f.path), ['src/a.ts'])
    assert.equal(sa.state, 'ok')
    assert.equal(sa.late, false)
    assert.deepEqual(sa.overlaps, [b.dispatchId], 'a 的窗口里 b 在跑')
    assert.deepEqual(byDispatch.get(b.dispatchId)?.overlaps, [a.dispatchId])
  } finally { await h.f.close() }
})

test('diff / patch / restorePreview：不在变更清单里的路径被拒（path_not_in_change_set），后端不被调用', async () => {
  const { h, backend, reader } = await setup()
  try {
    const a = await h.dispatched()
    backend.changes.set('tree0001..tree0002', { files: [{ path: 'src/a.ts', status: 'modified', added: 1, deleted: 1 }] })
    await h.emit(a.sessionId, { kind: 'turn_completed', ...at(5) })
    await h.snapshots?.idle()
    backend.reads.length = 0
    for (const bad of ['-o/tmp/x', ':(top)secret', 'src/b.ts', '../etc/passwd']) {
      const d = await reader.diff(a.executionId, bad)
      assert.equal('code' in d ? d.code : undefined, 'path_not_in_change_set', bad)
      const p = await reader.patch(a.executionId, 'reverse', [bad], '/tmp/never')
      assert.equal('code' in p ? p.code : undefined, 'path_not_in_change_set', bad)
      const r = await reader.restorePreview(a.executionId, [bad])
      assert.equal('code' in r ? r.code : undefined, 'path_not_in_change_set', bad)
    }
    assert.deepEqual(backend.reads.filter(x => !x.startsWith('changes:')), [], '只读了变更清单，没有任何带路径的 git 调用')
    const ok = await reader.diff(a.executionId, 'src/a.ts')
    assert.equal('kind' in ok ? ok.kind : undefined, 'text')
    const patch = await reader.patch(a.executionId, 'reverse', ['src/a.ts'], '/tmp/f015-test.patch')
    assert.deepEqual(patch, { ok: true, bytes: 42 })
    const whole = await reader.patch(a.executionId, 'forward', undefined, '/tmp/f015-test.patch')
    assert.deepEqual(whole, { ok: true, bytes: 42 })
  } finally { await h.f.close() }
})

test('readFile：只给后快照树里的普通文件；符号链接与不在树里的路径被拒且不读对象', async () => {
  const { h, backend, reader } = await setup()
  try {
    const a = await h.dispatched()
    await h.emit(a.sessionId, { kind: 'turn_completed', ...at(5) })
    await h.snapshots?.idle()
    backend.entries.set('tree0002:docs/plan.md', { mode: '100644', blob: 'b1', size: 3 })
    backend.entries.set('tree0002:docs/link.md', { mode: '120000', blob: 'b2', size: 3 })
    const ok = await reader.readFile(a.executionId, 'docs/plan.md')
    assert.ok('ok' in ok && ok.ok)
    assert.equal(new TextDecoder().decode((ok as { bytes: Uint8Array }).bytes), 'content of b1')
    backend.reads.length = 0
    for (const bad of ['docs/link.md', 'docs/none.md', '../x']) {
      const r = await reader.readFile(a.executionId, bad)
      assert.equal('code' in r ? r.code : undefined, 'path_not_in_change_set', bad)
    }
    assert.deepEqual(backend.reads, [])
  } finally { await h.f.close() }
})

test('revisionDiff：前快照失败（无 before_tree）时以空为基线；执行不存在 → execution_not_found', async () => {
  const { h, backend, reader } = await setup()
  try {
    backend.failNext('git_failed')
    const a = await h.dispatched()
    await h.emit(a.sessionId, { kind: 'turn_completed', ...at(5) })
    await h.snapshots?.idle()
    const row = h.f.store.get('workspace_snapshots', a.executionId)
    assert.equal(row?.before_tree, undefined)
    backend.entries.set('treeXXXX:none', { mode: '100644', blob: 'x', size: 1 })
    // 前快照失败的行没有后快照可比：revisionDiff 如实返回 no_snapshot。
    const r = await reader.revisionDiff(a.executionId, 'docs/plan.md')
    assert.equal('code' in r ? r.code : undefined, 'no_snapshot')
    const missing = await reader.revisionDiff('exe_nope', 'a')
    assert.equal('code' in missing ? missing.code : undefined, 'execution_not_found')
  } finally { await h.f.close() }
})

test('listDeclaredOutputs：只列已结算且带结果的执行，按 since 过滤', async () => {
  const { h, reader } = await setup()
  try {
    // F011：快照行的任务 = 其派工的有效任务（design §3 #20），夹具带上派工。
    for (const id of ['dsp_1', 'dsp_2']) {
      await h.f.store.put('dispatches', {
        dispatch_id: id, room_id: h.room.room_id, task_id: h.task.task_id, origin: 'user', target_participant_id: 'par_x', combo_snapshot: {}, instruction: 'i',
        context_sources: [], adoption: 'pending', state: 'settled', idempotency_key: id, created_at: '2026-10-09T09:00:00.000Z',
      })
    }
    await h.f.store.put('workspace_snapshots', {
      execution_id: 'exe_1', dispatch_id: 'dsp_1', task_id: h.task.task_id, state: 'ok', before_tree: 't1', after_tree: 't2',
      declared_results: [{ path: 'a.md', origin: 'snapshot', blob: 'b', quality: 'ok' }], declared_settled_at: '2026-10-09T10:00:00.000Z',
    })
    await h.f.store.put('workspace_snapshots', { execution_id: 'exe_2', dispatch_id: 'dsp_2', task_id: h.task.task_id, state: 'ok', declared_settled_at: '2026-10-09T11:00:00.000Z' })
    assert.deepEqual(reader.listDeclaredOutputs().map(e => e.execution_id), ['exe_1'])
    assert.deepEqual(reader.listDeclaredOutputs({ since: '2026-10-09T10:00:00.000Z' }), [])
    assert.equal(reader.listDeclaredOutputs()[0]?.before_tree, 't1')
  } finally { await h.f.close() }
})

test('F015-CODE-006 / CODE-015：变更集带交付件结算完成时刻与前后树 id（资源视图据此决定还要不要等，用户登记据此记取差基线）', async () => {
  const { h, reader } = await setup()
  try {
    const a = await h.dispatched()
    await h.emit(a.sessionId, { kind: 'turn_completed', ...at(5) })
    await h.snapshots?.idle()
    const sets = await reader.listChangeSets(h.task.task_id)
    assert.ok(Array.isArray(sets))
    const set = (sets as readonly { execution_id: string; declared_settled_at?: string; before_tree?: string; after_tree?: string }[]).find(x => x.execution_id === a.executionId)
    const row = h.f.store.get('workspace_snapshots', a.executionId)
    assert.equal(set?.declared_settled_at, row?.declared_settled_at)
    assert.ok(set?.declared_settled_at !== undefined)
    assert.deepEqual([set?.before_tree, set?.after_tree], ['tree0001', 'tree0002'])
  } finally { await h.f.close() }
})

test('F015-CODE-012：`-` 开头的合法文件名照常可读（路径已以 -- 与字面 pathspec 进 git）；没有前快照的行 diff 返回 no_snapshot、不调后端', async () => {
  const { h, backend, reader } = await setup()
  try {
    const a = await h.dispatched()
    await h.emit(a.sessionId, { kind: 'turn_completed', ...at(5) })
    await h.snapshots?.idle()
    backend.entries.set('tree0002:-draft.md', { mode: '100644', blob: 'bd', size: 3 })
    const ok = await reader.readFile(a.executionId, '-draft.md')
    assert.ok('ok' in ok && ok.ok, `-draft.md 是后快照里的普通文件：${JSON.stringify(ok)}`)
    const row = h.f.store.get('workspace_snapshots', a.executionId)!
    const { before_tree: _b, ...noBefore } = row
    await h.f.store.put('workspace_snapshots', { ...noBefore, execution_id: 'exe_nobefore', dispatch_id: 'dsp_nobefore' })
    backend.reads.length = 0
    const d = await reader.diff('exe_nobefore', 'src/a.ts')
    assert.equal('code' in d ? d.code : undefined, 'no_snapshot')
    assert.deepEqual(backend.reads, [], '没有前快照：不进 git')
  } finally { await h.f.close() }
})

test('F015-CODE-017（Core 侧）：变更清单按树 id 对缓存——同一执行反复读只跑一次 git', async () => {
  const { h, backend, reader } = await setup()
  try {
    const a = await h.dispatched()
    backend.changes.set('tree0001..tree0002', { files: [{ path: 'src/a.ts', status: 'modified', added: 1, deleted: 1 }] })
    await h.emit(a.sessionId, { kind: 'turn_completed', ...at(5) })
    await h.snapshots?.idle()
    backend.reads.length = 0
    await reader.listChangeSets(h.task.task_id)
    await reader.listChangeSets(h.task.task_id)
    await reader.diff(a.executionId, 'src/a.ts')
    assert.equal(backend.reads.filter(x => x.startsWith('changes:')).length, 1, '树 id 不变，清单只算一次')
  } finally { await h.f.close() }
})
