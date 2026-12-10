/**
 * F043（F043-CODE-004 / CODE-005；`NFR-001`、#12、#51）——
 * - 草稿目录记录「只写一次」：作用域已有记录时，以另一路径再记（模拟改根后的并行首派）返回原值、记录不变。任务与独立会话各一例。
 * - `rotation_reason` 先写 handing_off intent、对账补回 ExecutionRef：目录被删、进程存活、执行器没有回收动词 → 换新会话写 `scratch_rebuilt`；
 *   交付在 handing_off 之后崩溃，重启对账重建的执行原样带这个原因。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { dispatchStartOperationIdOf, executionIdOf } from '@qiaozhi/orkest-core-domain'

import { recordScratchPath } from '../src/scratch-workspace.ts'
import { dispatchHarness } from './support/dispatch-harness.ts'
import type { FakeScratch } from './support/fake-scratch.ts'
import { delivered, sendMode } from './support/mode-harness.ts'

test('只写一次：任务已有草稿记录时，以另一路径再记返回原值、记录不变（F043-CODE-004）', async () => {
  const h = await dispatchHarness()
  try {
    assert.equal(await recordScratchPath(h.f.store, { kind: 'task', id: h.task.task_id }, '/s1/task-x'), '/s1/task-x')
    assert.equal(await recordScratchPath(h.f.store, { kind: 'task', id: h.task.task_id }, '/s2/task-x'), '/s1/task-x', '沿用已有记录')
    assert.equal(h.f.store.get('tasks', h.task.task_id)?.scratch_path, '/s1/task-x', '记录没有被改写')
  } finally { await h.f.close() }
})

test('只写一次：独立会话同理；记录读不到返回 undefined、不写', async () => {
  const h = await dispatchHarness()
  try {
    const solo = { ...h.f.store.get('rooms', h.room.room_id)!, room_id: 'room-solo' }
    const { task_id: _t, ...independent } = solo
    await h.f.store.put('rooms', independent)
    assert.equal(await recordScratchPath(h.f.store, { kind: 'room', id: 'room-solo' }, '/s1/room-solo'), '/s1/room-solo')
    assert.equal(await recordScratchPath(h.f.store, { kind: 'room', id: 'room-solo' }, '/s2/room-solo'), '/s1/room-solo')
    assert.equal(h.f.store.get('rooms', 'room-solo')?.scratch_path, '/s1/room-solo')
    assert.equal(await recordScratchPath(h.f.store, { kind: 'task', id: 'tsk_gone' }, '/s/x'), undefined)
    assert.equal(h.f.store.get('tasks', 'tsk_gone'), undefined)
  } finally { await h.f.close() }
})

test('rotation_reason：handing_off 后崩溃，重启对账重建的执行原样带 scratch_rebuilt（#12 同类，F043-CODE-005）', async () => {
  const h = await dispatchHarness()
  const first = await delivered(h, 'm-1', 'implement')
  const exe1 = executionIdOf(first.dispatch_id)
  const session = h.f.store.get('executions', exe1)!.executor_session_id
  const dir = h.f.store.get('tasks', h.task.task_id)!.scratch_path!
  h.executors.writeTurn(session, exe1, 'completed', '好了。')
  await h.emit(session, { kind: 'turn_completed', at: 1_790_000_000_100, elapsedMs: 100 })
  // 进程仍存活、草稿目录被用户删掉；FakeExecutors 没有回收动词 → 本次换新会话并写原因。
  h.executors.setAlive(session, true)
  ;(h.scratch as FakeScratch).remove(dir)
  h.executors.hold('start')
  const before = h.executors.entered.start
  const second = await sendMode(h, 'm-2', 'implement')
  h.timers.fireAll()
  for (let i = 0; i < 300 && h.executors.entered.start === before; i++) await new Promise(res => setTimeout(res, 1))
  const intent = h.f.operations.get(dispatchStartOperationIdOf(second.dispatch_id))?.intent as { rotation_reason?: string; rotated_from_session_id?: string; session_id?: string }
  assert.equal(intent.rotation_reason, 'scratch_rebuilt', '原因先进 intent')
  assert.equal(intent.rotated_from_session_id, session)
  const exe2 = executionIdOf(second.dispatch_id)
  h.executors.writeTurn(intent.session_id!, exe2, 'open')
  const r = await h.restart()
  try {
    const rebuilt = r.f.store.get('executions', exe2)
    assert.ok(rebuilt, '对账补写了执行')
    assert.equal(rebuilt.rotation_reason, 'scratch_rebuilt', '对账原样落盘换会话原因')
    assert.equal(rebuilt.rotated_from_session_id, session)
    assert.equal(r.f.store.get('dispatches', second.dispatch_id)?.workspace_path, dir, '仍在按原路径重建的目录')
  } finally { await r.f.close() }
})
