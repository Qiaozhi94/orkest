/** F054 AC-004：冷接管的账号拒绝不换会话，并保留失败原因与历史。 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'

import { ExecutorServiceError } from '@qiaozhi/orkest-contracts'
import { executionIdOf } from '@qiaozhi/orkest-core-domain'

import { createCoreFacade } from '../src/wiring.ts'
import { coreFixture } from './support/core.ts'
import { FakeExecutors } from './support/fake-executors.ts'
import { fakeScratch } from './support/fake-scratch.ts'

const EXECUTOR = 'codex-work'
const REASON = 'Codex 工作账号授权已失效，请重新登录'

async function until(predicate: () => boolean): Promise<void> {
  for (let tries = 0; tries < 100 && !predicate(); tries++) await delay(5)
  assert.ok(predicate(), '派工须在等待上限内结算')
}

async function harness(t: TestContext) {
  const f = await coreFixture()
  const executors = new FakeExecutors()
  executors.register(EXECUTOR)
  const readLocal = executors.local.bind(executors)
  executors.local = async () => {
    const info = await readLocal()
    const now = Date.now()
    return { ...info, adapters: info.adapters.map(a => a.executorId === EXECUTOR ? {
      ...a, catalog: { state: 'verified' }, availableModels: ['test-model'], observedAt: now,
      codexAccount: { state: 'ready', observedAt: now },
    } : a) }
  }
  const core = await createCoreFacade({
    store: f.store, operations: f.operations, executors, runtimes: executors, readSessionEvents: executors.readSessionEvents,
    subscribeChanges: () => () => undefined, fallbackWorkspace: '/repo', scratch: fakeScratch(), startWindowMs: 0,
  })
  t.after(async () => { core.close(); await f.close() })
  core.dispatch.markReady()
  const { room } = await core.tasks.createTask({ goal: '绑定私有账号', idempotencyKey: 'f054-delivery' })
  const combo = (await core.combos()).find(c => c.executorId === EXECUTOR)
  assert.ok(combo)
  const first = await core.dispatch.send({
    roomId: room.room_id, clientMessageId: 'first', body: '留下上下文', mode: 'implement', mentions: [{ comboRef: combo.comboRef }],
  })
  assert.ok(first.ok, first.ok ? '' : first.message)
  const [sent] = first.dispatches
  assert.ok(sent)
  const id = executionIdOf(sent.dispatch_id)
  await until(() => f.store.get('dispatches', sent.dispatch_id)?.state === 'submitted')
  const execution = f.store.get('executions', id)
  assert.ok(execution)
  executors.writeTurn(execution.executor_session_id, id, 'completed', '原账号答复')
  executors.emit(execution.executor_session_id, { kind: 'turn_completed', at: Date.now(), elapsedMs: 1 })
  await until(() => f.store.get('dispatches', sent.dispatch_id)?.state === 'settled')
  return { core, executors, f, room, sent, execution }
}

test('F054 AC-004：初始绑定存活或失效时，结构化账号拒绝都不另开会话', async t => {
  for (const alive of [false, true]) {
    await t.test(alive ? '存活续派' : '冷接管', async sub => {
      const { core, executors, f, room, sent, execution } = await harness(sub)
      const originalSession = execution.executor_session_id
      const rejection = new ExecutorServiceError({ code: 'not_ready', message: REASON, details: { kind: 'codex_account_unavailable', executorId: EXECUTOR, reason: REASON } })
      executors.setAlive(originalSession, alive)
      if (alive) executors.onContinue = () => { throw rejection }
      else executors.failTakeoverWith(originalSession, rejection)

      const next = await core.dispatch.send({
        roomId: room.room_id, clientMessageId: 'second', body: '继续原会话', mode: 'implement', mentions: [{ participantId: sent.target_participant_id }],
      })
      assert.ok(next.ok, next.ok ? '' : next.message)
      const [pending] = next.dispatches
      assert.ok(pending)
      await until(() => ['failed', 'submitted'].includes(f.store.get('dispatches', pending.dispatch_id)?.state ?? ''))
      const rejected = f.store.get('dispatches', pending.dispatch_id)
      assert.equal(rejected?.state, 'failed', '账号拒绝不能通过轮换建新 session')
      assert.equal(rejected.failure_detail, REASON)
      assert.equal(executors.calls.start.length, 1)
      assert.deepEqual(executors.calls.takeover, alive ? [] : [originalSession])
      assert.deepEqual(executors.calls.continue.map(c => c.sessionId), alive ? [originalSession] : [])
      assert.equal(f.store.get('executions', executionIdOf(pending.dispatch_id)), undefined)
      assert.deepEqual(f.store.get('executions', execution.execution_id)?.executor_session_id, originalSession)
      assert.equal(f.store.get('dispatches', sent.dispatch_id)?.state, 'settled')
    })
  }
})

test('F054-CODE-001：运行中失去新鲜认证时，新轮次仍被拒绝，原会话仍可拒绝审批、跳过提问与停止', async t => {
  for (const mode of ['expired', 'logged_out'] as const) {
    await t.test(mode === 'expired' ? '30 秒认证缓存过期' : '运行中登出或认证探测失败', async sub => {
      const f = await coreFixture()
      const executors = new FakeExecutors()
      executors.register(EXECUTOR)
      executors.setCapabilities(EXECUTOR, { resume: true, stop: true, approvals: true, approvals_active: true, steer_followup: true })
      let authMode: 'fresh' | 'expired' | 'logged_out' = 'fresh'
      const readLocal = executors.local.bind(executors)
      executors.local = async () => {
        const info = await readLocal()
        const now = Date.now()
        return {
          ...info,
          adapters: info.adapters.map(a => {
            if (a.executorId !== EXECUTOR) return a
            if (authMode === 'fresh') {
              return { ...a, state: 'online' as const, catalog: { state: 'verified' as const }, availableModels: ['test-model'], observedAt: now, codexAccount: { state: 'ready' as const, observedAt: now } }
            }
            if (authMode === 'expired') {
              return { ...a, state: 'online' as const, catalog: { state: 'verified' as const }, availableModels: ['test-model'], observedAt: now - 31_000, codexAccount: { state: 'ready' as const, observedAt: now - 31_000 } }
            }
            return { ...a, state: 'offline' as const, reason: REASON, observedAt: now, codexAccount: { state: 'unavailable' as const, reason: REASON, observedAt: now } }
          }),
        }
      }
      const core = await createCoreFacade({
        store: f.store, operations: f.operations, executors, runtimes: executors, readSessionEvents: executors.readSessionEvents,
        subscribeChanges: () => () => undefined, fallbackWorkspace: '/repo', scratch: fakeScratch(), startWindowMs: 0,
      })
      sub.after(async () => { core.close(); await f.close() })
      core.dispatch.markReady()

      const { room } = await core.tasks.createTask({ goal: '控制运行中轮次', idempotencyKey: `f054-code-001-${mode}` })
      const other = await core.tasks.createTask({ goal: '验证新轮次仍被拒绝', idempotencyKey: `f054-code-001-new-${mode}` })
      const combo = (await core.combos()).find(c => c.executorId === EXECUTOR)
      assert.ok(combo)

      const first = await core.dispatch.send({
        roomId: room.room_id, clientMessageId: 'turn-1', body: '开始运行', mode: 'implement', mentions: [{ comboRef: combo.comboRef }],
      })
      assert.ok(first.ok, first.ok ? '' : first.message)
      const [sent] = first.dispatches
      assert.ok(sent)
      const executionId = executionIdOf(sent.dispatch_id)
      await until(() => f.store.get('dispatches', sent.dispatch_id)?.state === 'submitted')
      const execution = f.store.get('executions', executionId)
      assert.ok(execution)

      executors.emit(execution.executor_session_id, { kind: 'approval_request', requestId: 'req-1', approvalKind: 'command_execution', detail: { command: 'rm -rf tmp' }, at: Date.now(), elapsedMs: 1 })
      executors.emit(execution.executor_session_id, { kind: 'input_request', requestId: 'q-1', prompt: '继续吗？', answerable: true, questions: [{ id: 'confirm', question: '继续吗？', multiSelect: false, options: [{ id: 'yes', label: '是' }, { id: 'no', label: '否' }] }], at: Date.now(), elapsedMs: 2 })
      await until(() => f.store.get('executions', executionId)?.observed_state === 'waiting_approval')

      authMode = mode
      await core.dispatch.refreshAvailability()

      const blocked = await core.dispatch.send({
        roomId: other.room.room_id, clientMessageId: 'turn-new', body: '新派工应被拒', mode: 'implement', mentions: [{ comboRef: combo.comboRef }],
      })
      assert.equal(blocked.ok, false)
      if (!blocked.ok) assert.equal(blocked.code, 'executor_unavailable')

      const denied = await core.dispatch.answerApproval({ executionId, requestId: 'req-1', decision: 'deny' })
      assert.equal('ok' in denied && denied.ok, true, '已受理轮次应可拒绝待答审批')
      assert.equal(executors.calls.approve.length, 1)
      assert.deepEqual(executors.calls.approve[0], { requestId: 'req-1', sessionId: execution.executor_session_id, decision: 'deny', scope: 'once' })
      executors.emit(execution.executor_session_id, { kind: 'status', state: 'running', at: Date.now(), elapsedMs: 3 })
      await until(() => f.store.get('executions', executionId)?.observed_state === 'waiting_input')

      const declined = await core.dispatch.answerInput({ executionId, requestId: 'q-1', action: 'decline' })
      assert.equal('ok' in declined && declined.ok, true, '已受理轮次应可跳过待答提问')
      assert.equal(executors.calls.answerInput.length, 1)
      assert.deepEqual(executors.calls.answerInput[0], { requestId: 'q-1', sessionId: execution.executor_session_id, action: 'decline' })

      const stopped = await core.dispatch.stop(sent.dispatch_id)
      assert.equal('code' in stopped, false, '已受理轮次应可停止')
      assert.deepEqual(executors.calls.stop, [{ sessionId: execution.executor_session_id }])

      executors.unregister(EXECUTOR)
      const afterUnregister = await core.dispatch.stop(sent.dispatch_id)
      assert.equal('code' in afterUnregister ? afterUnregister.code : 'ok', 'executor_unavailable')
    })
  }
})
