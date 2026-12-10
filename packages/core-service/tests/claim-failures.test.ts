/**
 * F036 T006（`US-002`, `FR-002`, `AC-003`）：Room 视图的「会话未接管」提示由执行器服务的 `startupClaimFailure` 派生
 * （design §4）：只挂在该会话最近的那次执行上；旧实现没有该方法、问不到、或失败已清除时都不提示。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { startupClaimFailuresOf } from '../src/claim-failures.ts'
import { CLAUDE, CODEX, dispatchHarness } from './support/dispatch-harness.ts'
import { answered, delivered, executionOf } from './support/mode-harness.ts'

test('启动接管失败的会话 → 提示挂在它最近的执行上、带原因；其它会话不提示；清除后消失', async () => {
  const h = await dispatchHarness()
  try {
    const first = await answered(h, 'm-1', 'implement', '好', [CLAUDE.comboRef])
    const codex = await delivered(h, 'm-2', 'implement', [CODEX.comboRef])
    const again = await delivered(h, 'm-3', 'implement', [CLAUDE.comboRef])
    const e1 = executionOf(h, first.dispatch_id)!
    const e2 = executionOf(h, again.dispatch_id)!
    assert.equal(e2.executor_session_id, e1.executor_session_id, '续派同一成员：同一会话')
    const host = { store: h.f.store, executors: h.executors } as never
    const roomId = h.room.room_id
    assert.deepEqual(await startupClaimFailuresOf(host, roomId), [], '没有失败：不提示')

    h.executors.claimFailures.set(e1.executor_session_id, 'write ownership conflict on "x"')
    assert.deepEqual(await startupClaimFailuresOf(host, roomId), [{ executionId: e2.execution_id, reason: 'write ownership conflict on "x"' }],
      '只挂在最近的执行上，历史执行不重复；Codex 会话不提示')
    assert.ok(executionOf(h, codex.dispatch_id) !== undefined)

    h.executors.claimFailures.clear()
    assert.deepEqual(await startupClaimFailuresOf(host, roomId), [], '之后取到写句柄（清除）：提示消失')
  } finally { await h.f.close() }
})

test('F036-CODE-003：续派换了新会话后，旧会话的失败与这位成员无关——旧行、新行都不提示', async () => {
  const h = await dispatchHarness()
  try {
    const first = await answered(h, 'm-1', 'implement', '好', [CLAUDE.comboRef])
    const again = await delivered(h, 'm-2', 'implement', [CLAUDE.comboRef])
    const e1 = executionOf(h, first.dispatch_id)!
    const e2 = executionOf(h, again.dispatch_id)!
    const host = { store: h.f.store, executors: h.executors } as never
    h.executors.claimFailures.set(e1.executor_session_id, 'write ownership conflict on "x"')
    assert.deepEqual((await startupClaimFailuresOf(host, h.room.room_id)).map(c => c.executionId), [e2.execution_id], '前提：未换会话时挂在最近一行')
    // 续派时接管取不到 → 换新会话（rotated_from_session_id 指向旧会话）。
    await h.f.store.put('executions', { ...e2, executor_session_id: 'ses_rotated', rotated_from_session_id: e1.executor_session_id })
    assert.deepEqual(await startupClaimFailuresOf(host, h.room.room_id), [], '换新会话后不再提示「会话未接管」')
  } finally { await h.f.close() }
})

test('旧实现没有 startupClaimFailure、或查询抛错 → 不提示、不报错', async () => {
  const h = await dispatchHarness()
  try {
    await delivered(h, 'm-1', 'implement', [CLAUDE.comboRef])
    const roomId = h.room.room_id
    assert.deepEqual(await startupClaimFailuresOf({ store: h.f.store, executors: { list: () => h.executors.list() } } as never, roomId), [])
    const throwing = { list: () => h.executors.list(), startupClaimFailure: async () => { throw new Error('boom') } }
    assert.deepEqual(await startupClaimFailuresOf({ store: h.f.store, executors: throwing } as never, roomId), [])
  } finally { await h.f.close() }
})
