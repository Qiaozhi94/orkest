/**
 * F015 T010：执行终态出口（spec FR-001 / FR-004；design §5「执行终态出口」「幂等」「未交付的结算」；AC-005 / AC-007）。
 *
 * 锁住会静默失效的几件事（静默失效候选 2）：
 * 1. **运行期正常结束**（`binding.ts` 写终态，不经 settleExecution）也有后快照——挂错路径时日常派工永远只有前快照；
 * 2. 后快照在写终态的同一同步步骤入队，早于终态通知（hooks.terminal 的监听器）；
 * 3. 同一执行重复调用不重拍、不覆盖 after_tree；
 * 4. 前快照之后未交付（同步拒绝）记 not_delivered、不拍后快照；放弃 unknown 的执行补拍并记 late。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { WorkspaceSnapshots } from '../src/workspace-snapshots.ts'
import { at, dispatchHarness } from './support/dispatch-harness.ts'
import { FakeSnapshotBackend } from './support/fake-snapshot-backend.ts'

function harnessWith(backend: FakeSnapshotBackend) {
  let service: WorkspaceSnapshots | undefined
  const h = dispatchHarness({
    snapshots: deps => (service = new WorkspaceSnapshots({ ...deps, backend: () => backend })),
  })
  return { h, current: () => service }
}

/** 轮询到条件成立（上限 2 秒）：异步落盘的时刻取决于调度，固定等待在并行负载下会偶发读空（闸 6 取证）。 */
async function until(cond: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 400 && !cond(); i++) await new Promise(r => setTimeout(r, 5))
  assert.ok(cond(), `${what}：2 秒内未成立`)
}

test('运行期正常结束（binding 路径）：后快照入队并完成，快照行 ok、带 after_tree', async () => {
  const backend = new FakeSnapshotBackend()
  const { h: hp } = harnessWith(backend)
  const h = await hp
  try {
    const { executionId, sessionId } = await h.dispatched()
    await h.emit(sessionId, { kind: 'turn_completed', ...at(5) })
    await h.snapshots?.idle()
    const row = h.f.store.get('workspace_snapshots', executionId)
    assert.equal(row?.state, 'ok')
    assert.equal(row?.after_tree, 'tree0002')
    assert.ok(row?.after_at !== undefined)
    assert.equal(backend.count(`after:${executionId}`), 1)
  } finally { await h.f.close() }
})

test('后快照入队早于终态通知：终态监听器运行时后快照已在队列里', async () => {
  const backend = new FakeSnapshotBackend()
  const { h: hp } = harnessWith(backend)
  const h = await hp
  try {
    const { executionId, sessionId } = await h.dispatched()
    const release = backend.hold()
    const seenAtTerminal: boolean[] = []
    h.dispatch.onTerminal(() => { seenAtTerminal.push(backend.log.includes(`start:after:${executionId}`)) })
    await h.emit(sessionId, { kind: 'turn_completed', ...at(5) })
    await until(() => seenAtTerminal.length > 0, '终态通知已发出')
    assert.deepEqual(seenAtTerminal, [true], '终态通知（setTimeout(0) 异步）发出时，后快照已开始')
    release()
    await h.snapshots?.idle()
  } finally { await h.f.close() }
})

test('幂等：同一执行重复调用 onExecutionTerminal 不重拍、不覆盖 after_tree', async () => {
  const backend = new FakeSnapshotBackend()
  const { h: hp, current } = harnessWith(backend)
  const h = await hp
  try {
    const { executionId, sessionId } = await h.dispatched()
    await h.emit(sessionId, { kind: 'turn_completed', ...at(5) })
    await h.snapshots?.idle()
    const exec = h.f.store.get('executions', executionId)!
    current()?.onExecutionTerminal(exec, { late: true })
    current()?.onExecutionTerminal(exec)
    await h.snapshots?.idle()
    assert.equal(backend.count(`after:${executionId}`), 1, '只拍了一次后快照')
    const row = h.f.store.get('workspace_snapshots', executionId)
    assert.equal(row?.after_tree, 'tree0002')
    assert.equal(row?.state, 'ok', '不因重复调用改成 late')
  } finally { await h.f.close() }
})

test('同进程并发重复调用：第一次还在队列里时再调一次，不重复入队', async () => {
  const backend = new FakeSnapshotBackend()
  const { h: hp, current } = harnessWith(backend)
  const h = await hp
  try {
    const { executionId, sessionId } = await h.dispatched()
    const release = backend.hold()
    await h.emit(sessionId, { kind: 'turn_completed', ...at(5) })
    current()?.onExecutionTerminal(h.f.store.get('executions', executionId)!)
    release()
    await h.snapshots?.idle()
    assert.equal(backend.count(`after:${executionId}`), 1)
  } finally { await h.f.close() }
})

test('前快照之后执行器同步拒绝：快照行 not_delivered（失败码原样），不拍后快照', async () => {
  const backend = new FakeSnapshotBackend()
  const { h: hp } = harnessWith(backend)
  const h = await hp
  try {
    h.executors.reject('start', 'not_signed_in')
    const r = await h.send('m-1', '@codex 干活')
    assert.ok(r.ok)
    await h.elapse()
    await h.snapshots?.idle()
    const d = r.dispatches[0]!
    const rows = h.f.store.list('workspace_snapshots').filter(x => x.dispatch_id === d.dispatch_id)
    assert.equal(rows.length, 1)
    assert.equal(rows[0]?.state, 'not_delivered')
    assert.equal(rows[0]?.failure?.code, h.f.store.get('dispatches', d.dispatch_id)?.failure_code)
    assert.equal(backend.log.filter(l => l.startsWith('start:after:')).length, 0)
  } finally { await h.f.close() }
})

test('放弃 unknown 的执行：补拍后快照并记 late', async () => {
  const backend = new FakeSnapshotBackend()
  const { h: hp } = harnessWith(backend)
  const h = await hp
  try {
    const { executionId, dispatchId } = await h.dispatched()
    const exec = h.f.store.get('executions', executionId)!
    await h.f.store.put('executions', { ...exec, observed_state: 'unknown' })
    const abandoned = await h.dispatch.abandon(executionId)
    assert.equal('state' in abandoned ? abandoned.state : undefined, 'failed')
    await h.snapshots?.idle()
    const row = h.f.store.get('workspace_snapshots', executionId)
    assert.equal(row?.state, 'late')
    assert.ok(row?.after_tree !== undefined)
    assert.equal(h.f.store.get('dispatches', dispatchId)?.failure_code, 'unreachable')
  } finally { await h.f.close() }
})
