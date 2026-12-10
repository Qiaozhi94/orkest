/**
 * F015 T009：交付路径上的前快照（spec FR-001 / NFR-001；design §5「交付路径」「超时」；AC-001 / AC-002 / AC-016）。
 *
 * 锁住会静默失效的几件事：
 * 1. 前快照在 `handing_off` 之前完成——执行器收到指令之前快照已开始并结束（静默失效候选 2）；
 * 2. 前快照超时（含排队等待）不阻塞派工：派工照常 submitted，快照行 failed{timeout}；迟到的结果不改写已落的行；
 * 3. 无仓库 / 无可用 git 记 skipped_not_git 的两种原因；没有后端（宿主没有 subprocess）按 git_unavailable；
 * 4. 前快照失败时以 handing_off 时刻作窗口起点（重叠判定用）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { dispatchStartOperationIdOf } from '@qiaozhi/orkest-core-domain'

import { PRE_SNAPSHOT_TIMEOUT_MS, WorkspaceSnapshots } from '../src/workspace-snapshots.ts'
import { CLAUDE, at, dispatchHarness } from './support/dispatch-harness.ts'
import { FakeSnapshotBackend } from './support/fake-snapshot-backend.ts'

function harnessWith(backend: FakeSnapshotBackend | undefined, opts: { preTimeoutMs?: number } = {}) {
  return dispatchHarness({
    snapshots: deps => new WorkspaceSnapshots({
      ...deps, backend: () => backend, ...(opts.preTimeoutMs === undefined ? {} : { preTimeoutMs: opts.preTimeoutMs }),
    }),
  })
}

test('超时常量锁定：前快照 5000ms（含排队等待，DQ-002）', () => {
  assert.equal(PRE_SNAPSHOT_TIMEOUT_MS, 5000)
})

test('Git 仓库：前快照完成早于 handing_off 与 executors.start；快照行 before_ok、带树 id 与仓库标识', async () => {
  const backend = new FakeSnapshotBackend()
  const h = await harnessWith(backend)
  try {
    const seen: { start: number; phase: string | undefined }[] = []
    backend.onSnapshot = label => {
      if (label.startsWith('before:')) seen.push({ start: h.executors.calls.start.length, phase: h.f.store.list('operations').find(o => o.kind === 'dispatch_start')?.phase })
    }
    const { executionId, dispatchId } = await h.dispatched()
    assert.deepEqual(seen, [{ start: 0, phase: undefined }], '快照开始时执行器还没收到指令、operation 还没到 handing_off')
    const row = h.f.store.get('workspace_snapshots', executionId)
    assert.equal(row?.state, 'before_ok')
    assert.equal(row?.before_tree, 'tree0001')
    assert.equal(row?.repo_key, 'repo0000000000aa')
    assert.equal(row?.dispatch_id, dispatchId)
    assert.equal(row?.task_id, h.task.task_id)
    assert.equal(row?.window_start, row?.before_at, '前快照成功时窗口起点就是 before_at')
    const intentAt = (h.f.operations.get(dispatchStartOperationIdOf(dispatchId))?.intent as { started_at?: string } | undefined)?.started_at
    assert.ok(row?.before_at !== undefined && intentAt !== undefined && row.before_at <= intentAt, '前快照时刻不晚于 handing_off 的 intent 时刻')
  } finally { await h.f.close() }
})

test('前快照超时：派工照常 submitted，快照行 failed{timeout}，窗口起点取 handing_off 时刻；迟到的结果不改写', async () => {
  const backend = new FakeSnapshotBackend()
  const h = await harnessWith(backend, { preTimeoutMs: 30 })
  try {
    const release = backend.hold()
    const { executionId, dispatchId } = await h.dispatched()
    assert.equal(h.f.store.get('dispatches', dispatchId)?.state, 'submitted')
    const row = h.f.store.get('workspace_snapshots', executionId)
    assert.equal(row?.state, 'failed')
    assert.deepEqual(row?.failure && { phase: row.failure.phase, code: row.failure.code }, { phase: 'before', code: 'timeout' })
    const intentAt = (h.f.operations.get(dispatchStartOperationIdOf(dispatchId))?.intent as { started_at?: string } | undefined)?.started_at
    assert.equal(row?.window_start, intentAt)
    assert.ok(backend.log.includes('aborted:before:' + executionId), '运行中的快照经 signal 终止')
    release()
    await h.snapshots?.idle()
    assert.equal(h.f.store.get('workspace_snapshots', executionId)?.state, 'failed', '迟到的结果被丢弃')
    assert.equal(h.f.store.get('workspace_snapshots', executionId)?.before_tree, undefined)
  } finally { await h.f.close() }
})

test('超时含排队等待：前一执行的后快照挡在队列里时，本次前快照到点出队、不再开始', async () => {
  const backend = new FakeSnapshotBackend()
  const h = await harnessWith(backend, { preTimeoutMs: 30 })
  try {
    const first = await h.dispatched('m-1', '@codex 第一件')
    const release = backend.hold()
    await h.emit(first.sessionId, { kind: 'turn_completed', ...at(100) })
    const second = await h.dispatched('m-2', '@claude 第二件', [CLAUDE.comboRef])
    const row = h.f.store.get('workspace_snapshots', second.executionId)
    assert.equal(row?.state, 'failed')
    assert.equal(row?.failure?.code, 'timeout')
    assert.ok(!backend.log.includes('start:before:' + second.executionId), '排队等待超时：本次前快照没有开始')
    release()
    await h.snapshots?.idle()
    assert.equal(h.f.store.get('workspace_snapshots', first.executionId)?.state, 'ok', '前一执行的后快照照常完成')
  } finally { await h.f.close() }
})

test('前快照出错（非超时）：派工照常交付，快照行 failed{git_failed}', async () => {
  const backend = new FakeSnapshotBackend()
  const h = await harnessWith(backend)
  try {
    backend.failNext('git_failed')
    const { executionId, dispatchId } = await h.dispatched()
    assert.equal(h.f.store.get('dispatches', dispatchId)?.state, 'submitted')
    assert.equal(h.f.store.get('workspace_snapshots', executionId)?.failure?.code, 'git_failed')
  } finally { await h.f.close() }
})

for (const reason of ['no_repo', 'git_unavailable'] as const) {
  test(`无可快照的仓库（${reason}）：skipped_not_git{${reason}}，不调快照`, async () => {
    const backend = new FakeSnapshotBackend()
    backend.location = { ok: false, reason }
    const h = await harnessWith(backend)
    try {
      const { executionId } = await h.dispatched()
      const row = h.f.store.get('workspace_snapshots', executionId)
      assert.equal(row?.state, 'skipped_not_git')
      assert.equal(row?.skip_reason, reason)
      assert.equal(backend.log.length, 0)
    } finally { await h.f.close() }
  })
}

test('没有快照后端（宿主未提供 subprocess）：skipped_not_git{git_unavailable}，派工照常', async () => {
  const h = await harnessWith(undefined)
  try {
    const { executionId, dispatchId } = await h.dispatched()
    assert.equal(h.f.store.get('dispatches', dispatchId)?.state, 'submitted')
    assert.equal(h.f.store.get('workspace_snapshots', executionId)?.skip_reason, 'git_unavailable')
  } finally { await h.f.close() }
})

test('不装快照服务的装配（旧测试台 / 只装 Core 的单测）：交付行为不变、不写快照行', async () => {
  const h = await dispatchHarness()
  try {
    const { executionId, dispatchId } = await h.dispatched()
    assert.equal(h.f.store.get('dispatches', dispatchId)?.state, 'submitted')
    assert.equal(h.f.store.get('workspace_snapshots', executionId), undefined)
  } finally { await h.f.close() }
})

test('F015-CODE-011：定位仓库也在前快照截止之内——locate 挂起时到点降级为 failed{timeout}，派工照常交付', { timeout: 10_000 }, async () => {
  const backend = new FakeSnapshotBackend()
  backend.locateGate = new Promise<void>(() => {})
  const h = await harnessWith(backend, { preTimeoutMs: 30 })
  try {
    const { executionId, dispatchId } = await h.dispatched()
    assert.equal(h.f.store.get('dispatches', dispatchId)?.state, 'submitted')
    const row = h.f.store.get('workspace_snapshots', executionId)
    assert.equal(row?.state, 'failed')
    assert.equal(row?.failure?.code, 'timeout')
  } finally { await h.f.close() }
})

test('F015-CODE-011：暂时性的 git_unavailable 不缓存——下一次派工重新定位，成功即正常拍快照', async () => {
  const backend = new FakeSnapshotBackend()
  backend.locateQueue.push({ ok: false, reason: 'git_unavailable', detail: '瞬时失败' })
  const h = await harnessWith(backend)
  try {
    const first = await h.dispatched('m-1', '@codex a')
    assert.equal(h.f.store.get('workspace_snapshots', first.executionId)?.skip_reason, 'git_unavailable')
    const second = await h.dispatched('m-2', '@claude b', [CLAUDE.comboRef])
    assert.equal(h.f.store.get('workspace_snapshots', second.executionId)?.state, 'before_ok', '重新定位成功即拍快照')
  } finally { await h.f.close() }
})

test('F015-CODE-021：派工在前快照写下 pending_before 之前被撤销——快照行最终为 not_delivered，不留 before_ok', { timeout: 10_000 }, async () => {
  const backend = new FakeSnapshotBackend()
  let release!: () => void
  backend.locateGate = new Promise<void>(r => { release = r })
  const h = await harnessWith(backend)
  try {
    const sent = await h.send('m-1', '@codex 干活')
    assert.ok(sent.ok)
    const dispatchId = sent.dispatches[0]!.dispatch_id
    h.timers.fireAll()
    for (let i = 0; i < 200 && backend.locateCalls === 0; i++) await new Promise(r => setTimeout(r, 5))
    const cancelled = await h.dispatch.cancelPendingStart(dispatchId)
    assert.ok(!('code' in cancelled), JSON.stringify(cancelled))
    release()
    await h.dispatch.idle()
    await h.snapshots?.idle()
    const row = h.f.store.list('workspace_snapshots').find(r => r.dispatch_id === dispatchId)
    assert.equal(row?.state, 'not_delivered', `撤销后不留 before_ok：${JSON.stringify(row)}`)
    assert.equal(h.executors.calls.start.length, 0)
  } finally { await h.f.close() }
})
