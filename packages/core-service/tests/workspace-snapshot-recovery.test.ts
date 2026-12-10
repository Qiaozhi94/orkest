/**
 * F015 T010：重启与对账下的快照行（spec FR-004 / NFR-002；design §5「重启对账」「幂等」；AC-005 / AC-015）。
 *
 * - 执行中宿主崩溃：重启接管把执行结算到终态时补拍后快照，记 late；
 * - 崩溃前后快照已完成：重启对账（对每个终态执行调用出口）不重拍、不覆盖；
 * - 崩在前快照中（pending_before）：先记 failed{host_restarted}；派工随之按未交付结算，最终 not_delivered；
 * - 前快照之后、交给执行器之前崩溃（对账判 start_interrupted、没有 ExecutionRef）：记 not_delivered。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { executionIdOf, sessionIdOf } from '@qiaozhi/orkest-core-domain'

import { WorkspaceSnapshots } from '../src/workspace-snapshots.ts'
import { until } from './support/core.ts'
import { at, dispatchHarness } from './support/dispatch-harness.ts'
import { FakeSnapshotBackend } from './support/fake-snapshot-backend.ts'

function harnessWith(backend: FakeSnapshotBackend) {
  return dispatchHarness({ snapshots: deps => new WorkspaceSnapshots({ ...deps, backend: () => backend }) })
}

test('执行中崩溃：重启接管结算到终态时补拍后快照，记 late', async () => {
  const backend = new FakeSnapshotBackend()
  const h = await harnessWith(backend)
  try {
    const { executionId, sessionId } = await h.dispatched()
    // 轮次在日志里已结束，但进程「崩溃」前没来得及处理事件：只写日志、不经绑定。
    h.executors.writeTurn(sessionId, executionId, 'completed', '好了。')
    const r = await h.restart()
    try {
      await r.dispatch.idle()
      await until(() => r.f.store.get('workspace_snapshots', executionId)?.state === 'late', '重启后补拍后快照')
      const after = r.f.store.get('workspace_snapshots', executionId)
      assert.equal(r.f.store.get('executions', executionId)?.observed_state, 'completed')
      assert.equal(after?.state, 'late')
      assert.ok(after?.after_tree !== undefined)
    } finally { await r.f.close() }
  } finally { /* h.f 已被重启接管 */ }
})

test('崩溃前后快照已完成：重启对账不重拍、不覆盖 after_tree', async () => {
  const backend = new FakeSnapshotBackend()
  const h = await harnessWith(backend)
  const { executionId, sessionId } = await h.dispatched()
  await h.emit(sessionId, { kind: 'turn_completed', ...at(5) })
  await h.snapshots?.idle()
  const before = h.f.store.get('workspace_snapshots', executionId)
  const r = await h.restart()
  try {
    await new Promise(res => setTimeout(res, 5))
    assert.deepEqual(r.f.store.get('workspace_snapshots', executionId), before)
    assert.equal(backend.count(`after:${executionId}`), 1)
  } finally { await r.f.close() }
})

test('崩在前快照中（pending_before）：重启后先记 host_restarted，派工随即按未交付结算 → not_delivered{start_interrupted}', async () => {
  const backend = new FakeSnapshotBackend()
  const h = await harnessWith(backend)
  const release = backend.hold()
  const sent = await h.send('m-1', '@codex 干活')
  assert.ok(sent.ok)
  h.timers.fireAll()
  const executionId = executionIdOf(sent.dispatches[0]!.dispatch_id)
  await until(() => h.f.store.get('workspace_snapshots', executionId)?.state === 'pending_before', '前快照在进行中')
  const r = await h.restart()
  try {
    await until(() => r.f.store.get('workspace_snapshots', executionId)?.state === 'not_delivered', '快照行结算为未交付')
    const row = r.f.store.get('workspace_snapshots', executionId)
    // 前快照没完成就不会写 handing_off：派工一定没交给执行器，最终态是 not_delivered（不是停在 failed）。
    assert.equal(row?.state, 'not_delivered')
    assert.equal(row?.failure?.code, 'start_interrupted')
  } finally { release(); await r.f.close() }
})

test('前快照之后、交给执行器之前崩溃（对账判 start_interrupted）：记 not_delivered', async () => {
  const backend = new FakeSnapshotBackend()
  const h = await harnessWith(backend)
  const hold = h.executors.hold('start')
  const sent = await h.send('m-1', '@codex 干活')
  assert.ok(sent.ok)
  h.timers.fireAll()
  await until(() => h.executors.entered.start > 0, '前快照完成并进入执行器 start')
  const executionId = executionIdOf(sent.dispatches[0]!.dispatch_id)
  assert.equal(h.f.store.get('workspace_snapshots', executionId)?.state, 'before_ok')
  // 「崩溃」：start 永不返回；日志里也没有本次锚点 → 对账判 start_interrupted。
  const r = await h.restart()
  try {
    await until(() => r.f.store.get('workspace_snapshots', executionId)?.state === 'not_delivered', '快照行结算为未交付')
    const d = r.f.store.get('dispatches', sent.dispatches[0]!.dispatch_id)
    assert.equal(d?.failure_code, 'start_interrupted')
    assert.equal(r.f.store.get('workspace_snapshots', executionId)?.state, 'not_delivered')
  } finally { hold(); await r.f.close() }
})

test('F015-CODE-008：交付窗口内崩溃且读不出会话日志（对账判 delivery_unknown）——经 endUndelivered 补拍后快照，记 late', async () => {
  const backend = new FakeSnapshotBackend()
  const h = await harnessWith(backend)
  const hold = h.executors.hold('start')
  const sent = await h.send('m-1', '@codex 干活')
  assert.ok(sent.ok)
  h.timers.fireAll()
  await until(() => h.executors.entered.start > 0, '前快照完成并进入执行器 start')
  const dispatchId = sent.dispatches[0]!.dispatch_id
  const executionId = executionIdOf(dispatchId)
  assert.equal(h.f.store.get('workspace_snapshots', executionId)?.state, 'before_ok')
  h.executors.failLogRead(sessionIdOf(dispatchId))
  const r = await h.restart()
  try {
    assert.equal(r.f.store.get('dispatches', dispatchId)?.failure_code, 'delivery_unknown')
    await until(() => r.f.store.get('workspace_snapshots', executionId)?.state === 'late', '交付结果不明的执行补拍后快照（late）')
    assert.ok(r.f.store.get('workspace_snapshots', executionId)?.after_tree !== undefined)
  } finally { hold(); await r.f.close() }
})

test('F015-CODE-008：快照行对账——派工已落 delivery_unknown、行仍停在 before_ok（崩在补拍入队之前）→ 重启后补拍，记 late', async () => {
  const backend = new FakeSnapshotBackend()
  const h = await harnessWith(backend)
  const sent = await h.send('m-1', '@codex 干活')
  assert.ok(sent.ok)
  const d = sent.dispatches[0]!
  const executionId = executionIdOf(d.dispatch_id)
  // 直接构造崩溃现场：派工已按交付结果不明结束（没有 ExecutionRef），快照行停在前快照完成。
  await h.f.store.put('dispatches', { ...h.f.store.get('dispatches', d.dispatch_id)!, state: 'failed', failure_code: 'delivery_unknown', settled_at: h.f.now() })
  await h.f.store.put('workspace_snapshots', { execution_id: executionId, dispatch_id: d.dispatch_id, task_id: h.task.task_id, repo_key: 'repo0000000000aa', workdir_rel: '', state: 'before_ok', before_tree: 'tree0009', before_at: h.f.now(), window_start: h.f.now() })
  const r = await h.restart()
  try {
    await until(() => r.f.store.get('workspace_snapshots', executionId)?.state === 'late', '快照行对账补拍（late）')
  } finally { await r.f.close() }
})
