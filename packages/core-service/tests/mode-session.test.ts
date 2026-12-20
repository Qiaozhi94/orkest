/**
 * F004 T031：交付路径按模式选会话（spec FR-001 / FR-004、AC-001 / AC-005；design §5 第 1 / 4 步）。
 *
 * - 验证 / 并行调研一律新建会话（cold_start）；讨论 / 规划 / 实现 / 返工沿用 F003 chooseSession（续用 / 接管 / 换新会话）；
 * - chooseSession 对上一派工缺 source_message_id（F005 推荐派工）不再换会话；有 source_message_id 但消息读不到才换（DOC-050）；
 * - 不变量：验证派工选出的会话 ≠ 被验证派工的会话，违反即 failed(verify_session_reuse)、不交给执行器（以构造的记录触发）；
 * - 工作模式不写进 operation intent 的 `mode`（那个字段表示新建 / 续用会话）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { dispatchStartOperationIdOf, executionIdOf, sessionIdOf } from '@qiaozhi/orkest-core-domain'
import type { Dispatch } from '@qiaozhi/orkest-core-domain'

import { CLAUDE, CODEX, dispatchHarness } from './support/dispatch-harness.ts'
import { answered, delivered, executionOf, reload, sendMode } from './support/mode-harness.ts'

test('F062 验证：首轮新建隔离会话、cold_start；第 2 轮同组合续接检视者自身会话，绝不续用实现者会话', async () => {
  const h = await dispatchHarness()
  try {
    const impl = await answered(h, 'm-1', 'implement', '写好了。')
    const implSession = executionOf(h, impl.dispatch_id)?.executor_session_id
    const v1 = await answered(h, 'm-v1', 'verify', '检视通过 1。')
    const exec1 = executionOf(h, v1.dispatch_id)
    assert.deepEqual([exec1?.executor_session_id, exec1?.cold_start], [sessionIdOf(v1.dispatch_id), true])
    assert.notEqual(exec1?.executor_session_id, implSession)
    const v2 = await delivered(h, 'm-v2', 'verify')
    const exec2 = executionOf(h, v2.dispatch_id)
    assert.deepEqual([exec2?.executor_session_id, exec2?.cold_start], [exec1?.executor_session_id, false])
    assert.notEqual(exec2?.executor_session_id, implSession)
  } finally { await h.f.close() }
})

test('讨论 / 规划 / 实现 / 返工：续用该成员当前的会话', async () => {
  const h = await dispatchHarness()
  try {
    const first = await answered(h, 'm-1', 'implement', '写好了。')
    const session = executionOf(h, first.dispatch_id)?.executor_session_id
    await answered(h, 'm-v', 'verify', '不通过。', [CLAUDE.comboRef], { subjectDispatchId: first.dispatch_id })
    for (const [id, mode] of [['m-2', 'discuss'], ['m-3', 'plan'], ['m-4', 'rework'], ['m-5', 'implement']] as const) {
      const d = await answered(h, id, mode, `${mode} 完成`)
      assert.equal(executionOf(h, d.dispatch_id)?.executor_session_id, session, mode)
      assert.equal(executionOf(h, d.dispatch_id)?.cold_start, false, mode)
    }
  } finally { await h.f.close() }
})

test('DOC-050 正例：上一派工没有 source_message_id（F005 推荐派工）→ 仍续用同一会话，不断开续派链', async () => {
  const h = await dispatchHarness()
  try {
    const first = await answered(h, 'm-1', 'implement', '写好了。')
    const { source_message_id: _dropped, ...recommended } = reload(h, first.dispatch_id)
    await h.f.store.put('dispatches', recommended as Dispatch)
    const next = await delivered(h, 'm-2', 'implement')
    assert.equal(executionOf(h, next.dispatch_id)?.executor_session_id, executionOf(h, first.dispatch_id)?.executor_session_id)
    assert.equal(executionOf(h, next.dispatch_id)?.rotated_from_session_id, undefined)
  } finally { await h.f.close() }
})

test('DOC-050 反例：上一派工有 source_message_id 但消息读不到（F003 旧派工的增量起点丢失）→ 换新会话并记 rotated_from', async () => {
  const h = await dispatchHarness()
  try {
    const first = await answered(h, 'm-1', 'implement', '写好了。')
    const oldSession = executionOf(h, first.dispatch_id)?.executor_session_id
    await h.f.store.put('dispatches', { ...reload(h, first.dispatch_id), source_message_id: 'msg_gone' })
    const next = await delivered(h, 'm-2', 'implement')
    const exec = executionOf(h, next.dispatch_id)
    assert.deepEqual([exec?.executor_session_id, exec?.rotated_from_session_id, exec?.cold_start], [sessionIdOf(next.dispatch_id), oldSession, true])
  } finally { await h.f.close() }
})

test('不变量：验证派工选出的会话等于被验证派工的会话（构造记录触发）→ failed(verify_session_reuse)，不交给执行器，F062 专职检视成员保持 active', async () => {
  const h = await dispatchHarness()
  try {
    const impl = await answered(h, 'm-1', 'implement', '写好了。')
    const verify = await sendMode(h, 'm-v', 'verify', [CODEX.comboRef], { subjectDispatchId: impl.dispatch_id })
    // 构造：被验证派工的另一条执行引用落在验证派工将要新建的会话上（只可能是实现缺陷）。
    const implExec = executionOf(h, impl.dispatch_id)!
    await h.f.store.put('executions', { ...implExec, execution_id: 'exe_forged', sequence: 2, executor_session_id: sessionIdOf(verify.dispatch_id) })
    h.executors.writeTurn(sessionIdOf(verify.dispatch_id), 'exe_forged', 'completed', '写好了。') // 让回答仍可读，只剩会话复用这一个问题
    const startsBefore = h.executors.calls.start.length
    await h.elapse()
    const after = reload(h, verify.dispatch_id)
    assert.deepEqual([after.state, after.failure_code], ['failed', 'verify_session_reuse'])
    assert.equal(h.executors.calls.start.length, startsBefore, '不交给执行器')
    assert.equal(h.f.operations.get(dispatchStartOperationIdOf(verify.dispatch_id))?.outcome, 'verify_session_reuse')
    assert.equal(h.f.store.get('participants', verify.target_participant_id)?.state, 'active')
  } finally { await h.f.close() }
})

test('operation intent 的 mode 仍是 start / continue（新建 / 续用会话），工作模式只在 Dispatch 上', async () => {
  const h = await dispatchHarness()
  try {
    const first = await answered(h, 'm-1', 'implement', '写好了。')
    const second = await delivered(h, 'm-2', 'discuss')
    const intentMode = (id: string) => (h.f.operations.get(dispatchStartOperationIdOf(id))?.intent as { mode?: string } | undefined)?.mode
    assert.deepEqual([intentMode(first.dispatch_id), intentMode(second.dispatch_id)], ['start', 'continue'])
    assert.deepEqual([first.mode, second.mode], ['implement', 'discuss'])
    assert.ok(executionOf(h, second.dispatch_id)?.execution_id === executionIdOf(second.dispatch_id))
  } finally { await h.f.close() }
})
