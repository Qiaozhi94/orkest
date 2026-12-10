/**
 * F016-CODE-039 回归（TR-004；design §4「Core 读接口」）：终态的派工迁移通知（`orkest/dispatch-transition`）自己先等该执行在途的
 * handoff 受理（`HandoffIntake.idle`），不依赖「推荐落地监听器先注册、钩子串行执行」的顺序——插件收到终态就排命令核对、读
 * `failure_class`，受理没落盘就读不到。这里把迁移监听器注册在 startDispatch 之前（排在落推荐监听器前面），并让受理卡在组合事实上。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { executionIdOf, handoffSuggestionIdOf } from '@qiaozhi/orkest-core-domain'

import { DispatchService, TaskService, startDispatch } from '../src/logic.ts'
import type { ComboFact } from '../src/logic.ts'
import { coreFixture, until } from './support/core.ts'
import { CLAUDE, CODEX, DEFAULT_FACTS } from './support/dispatch-harness.ts'
import { FakeExecutors, ManualTimers } from './support/fake-executors.ts'
import { fakeScratch } from './support/fake-scratch.ts'

const COMBOS = new Map([[CODEX.comboRef, CODEX], [CLAUDE.comboRef, CLAUDE]])

test('终态迁移通知先等在途受理：监听器排在落推荐之前，收到 settled 时 handoff 建议已落盘', async t => {
  const f = await coreFixture()
  const executors = new FakeExecutors()
  const timers = new ManualTimers()
  let release = (): void => undefined
  let gate: Promise<void> | undefined
  const comboFacts = async (): Promise<readonly ComboFact[]> => { await gate; return DEFAULT_FACTS }
  const dispatch = new DispatchService({
    ...f, executors, timers, fallbackWorkspace: '/repo', scratch: fakeScratch(), resolveCombo: ref => COMBOS.get(ref), resubscribeDelayMs: 1,
    readSessionEvents: executors.readSessionEvents, runtimes: executors, comboFacts, adapterWaitMs: 500,
  })
  const seen: { to: string; suggestionLanded: boolean }[] = []
  let exe = ''
  // 先于 startDispatch 注册：钩子按注册顺序串行，迁移监听器排在落推荐监听器之前。
  const off = dispatch.capability.onTransition(e => { seen.push({ to: e.to, suggestionLanded: f.store.get('handoff_suggestions', handoffSuggestionIdOf(exe, 1)) !== undefined }) })
  const started = await startDispatch(dispatch, f, { comboFacts, timers, executors })
  const idle = t.mock.method(started.intake, 'idle')
  try {
    const { room } = await new TaskService(f).createTask({ goal: 'g', idempotencyKey: 'k' })
    const sent = await dispatch.send({ roomId: room.room_id, clientMessageId: 'm', body: '@codex', mentions: [{ comboRef: CODEX.comboRef }], mode: 'implement' })
    assert.ok(sent.ok)
    timers.fireAll()
    await dispatch.idle()
    const d = sent.dispatches[0]!
    exe = executionIdOf(d.dispatch_id)
    const session = f.store.get('executions', exe)!.executor_session_id
    gate = new Promise<void>(resolve => { release = resolve })
    const call = executors.hostToolRegistration!.onCall({ executionId: exe, toolName: 'handoff', callSeq: 1, args: { action: 'done', reason: '完成' }, via: 'callback' })
    executors.writeTurn(session, exe, 'completed', '做完了')
    executors.emit(session, { kind: 'turn_completed', at: 0, elapsedMs: 0 })
    await until(() => idle.mock.calls.some(call => call.arguments[0] === exe) && f.store.get('dispatches', d.dispatch_id)?.state === 'settled', '派工已结算且终态通知在等受理')
    assert.equal(seen.some(e => e.to === 'settled'), false, '受理未落盘时未通知终态')
    release()
    await call
    await dispatch.idle()
    const terminal = seen.find(e => e.to === 'settled')
    assert.ok(terminal !== undefined, JSON.stringify(seen))
    assert.equal(terminal.suggestionLanded, true, '收到终态通知时受理已落盘')
  } finally { release(); off(); started.stop(); dispatch.close(); await f.close() }
})
