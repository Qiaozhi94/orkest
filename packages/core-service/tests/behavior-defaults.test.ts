/**
 * F062（AC-001 / FR-001 / FR-002 / IR-002；BUG-20261215004）：
 * Host 默认行为与行为组合图解耦——跨端不传 mode 连续追问（含换会话摘要）永不跳入 verify/discuss；
 * 独立会话 startRoom 与追问默认 discuss；显式切换 implement 后延续 implement；
 * RoomView.defaultBehavior（ProjectionService.defaultBehavior）与 previewContext.defaultMode 同源收敛。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { defaultMemberIdOf } from '@qiaozhi/orkest-core-domain'

import { LifecycleService, ProjectionService, CoordinatorService } from '../src/logic.ts'
import { CLAUDE, CODEX, DEFAULT_FACTS, at, dispatchHarness } from './support/dispatch-harness.ts'
import { answered, executionOf, reload, sendMode } from './support/mode-harness.ts'

test('F062 AC-001：任务会话完成 implement 后 6 轮不传 mode 追问（含换会话摘要）恒为 implement，绝不跳入 verify', async () => {
  const h = await dispatchHarness({ f005: { facts: () => DEFAULT_FACTS } })
  h.executors.setCapabilities('codex', { resume: true })
  const projection = new ProjectionService({ store: h.f.store, readSessionEvents: h.executors.readSessionEvents })
  try {
    const impl1 = await answered(h, 'm-1', 'implement', '代码已拉取。')
    const defaultMember = defaultMemberIdOf(h.room.room_id, CODEX.comboRef)
    assert.equal(impl1.target_participant_id, defaultMember)

    // 即使开发实例停在 implement -> verify，投影与预览默认行为仍为 implement
    assert.equal(projection.defaultBehavior(h.room.room_id), 'implement')
    const preview1 = await h.dispatch.previewContext({ roomId: h.room.room_id, target: { comboRef: CODEX.comboRef }, mode: 'implement' })
    assert.ok(!('code' in preview1) && preview1.ok)
    assert.equal(preview1.defaultMode, 'implement')

    // 触发一次换会话摘要（purpose: 'session_summary', mode: 'discuss'），不得篡改任务默认行为（#47）
    const rot = await h.dispatch.rotateMemberSession({ roomId: h.room.room_id, participantId: defaultMember, idempotencyKey: 'rot-1' })
    assert.ok('ok' in rot && rot.ok)
    await h.elapse()
    const rotExec = executionOf(h, rot.dispatch.dispatch_id)
    assert.ok(rotExec)
    h.executors.writeTurn(rotExec.executor_session_id, rotExec.execution_id, 'completed', '交接摘要：已完成拉取。')
    await h.emit(rotExec.executor_session_id, { kind: 'turn_completed', ...at() })
    h.f.tick()
    assert.equal(projection.defaultBehavior(h.room.room_id), 'implement', '摘要派工不得把默认行为翻成 discuss')

    // 连续 6 轮不传 mode 追问：全部稳定落入 implement 并复用默认成员
    for (let i = 2; i <= 7; i++) {
      const r = await h.dispatch.send({ roomId: h.room.room_id, clientMessageId: `m-${i}`, body: `追问 ${i}`, mentions: [{ comboRef: CODEX.comboRef }] })
      assert.ok(r.ok, r.ok ? '' : `${r.code}: ${r.message}`)
      const d = r.dispatches[0]!
      assert.deepEqual([d.mode, d.mode_source, d.target_participant_id], ['implement', 'default', defaultMember], `第 ${i} 轮不应跳出 implement`)
      await h.elapse()
      const exec = executionOf(h, d.dispatch_id)!
      h.executors.writeTurn(exec.executor_session_id, exec.execution_id, 'completed', `回答 ${i}`)
      await h.emit(exec.executor_session_id, { kind: 'turn_completed', ...at() })
      h.f.tick()
    }
    const agents = h.f.store.list('participants').filter(p => p.room_id === h.room.room_id && p.kind === 'agent')
    assert.equal(agents.length, 1, '全程未显式检视时不派生额外成员')
  } finally { await h.f.close() }
})

test('F062 AC-001：独立会话 startRoom 及追问默认 discuss，显式切换 implement 后延续 implement', async () => {
  const h = await dispatchHarness({ f005: { facts: () => DEFAULT_FACTS } })
  const coordinator = new CoordinatorService({ ...h.f, comboFacts: async () => DEFAULT_FACTS }, h.dispatch)
  const lifecycle = new LifecycleService({ store: h.f.store, operations: h.f.operations, now: h.f.now, dispatch: h.dispatch, coordinator, executors: h.executors })
  const projection = new ProjectionService({ store: h.f.store, readSessionEvents: h.executors.readSessionEvents })
  try {
    const started = await lifecycle.startRoom({ idempotencyKey: 'solo-1', clientMessageId: 'sm-1', body: '聊聊方案', mentions: [{ comboRef: CODEX.comboRef }] })
    assert.ok(!('code' in started), 'code' in started ? started.message : '')
    assert.ok(started.send.ok)
    const first = started.send.dispatches[0]!
    assert.deepEqual([first.mode, first.mode_source], ['discuss', 'default'], '独立会话首派未传 mode 默认 discuss')
    await h.elapse()
    const e1 = executionOf(h, first.dispatch_id)!
    h.executors.writeTurn(e1.executor_session_id, e1.execution_id, 'completed', '讨论回答 1')
    await h.emit(e1.executor_session_id, { kind: 'turn_completed', ...at() })
    h.f.tick()

    assert.equal(projection.defaultBehavior(started.room.room_id), 'discuss')
    // 显式切到 implement 后，再不传 mode 延续 implement
    const implRes = await h.dispatch.send({ roomId: started.room.room_id, clientMessageId: 'sm-2', body: '开始写', mentions: [{ comboRef: CODEX.comboRef }], mode: 'implement' })
    assert.ok(implRes.ok)
    await h.elapse()
    const e2 = executionOf(h, implRes.dispatches[0]!.dispatch_id)!
    h.executors.writeTurn(e2.executor_session_id, e2.execution_id, 'completed', '已实现')
    await h.emit(e2.executor_session_id, { kind: 'turn_completed', ...at() })
    h.f.tick()

    assert.equal(projection.defaultBehavior(started.room.room_id), 'implement')
    const follow = await h.dispatch.send({ roomId: started.room.room_id, clientMessageId: 'sm-3', body: '继续补一行', mentions: [{ comboRef: CODEX.comboRef }] })
    assert.ok(follow.ok)
    assert.deepEqual([follow.dispatches[0]!.mode, follow.dispatches[0]!.mode_source], ['implement', 'default'])
  } finally { await h.f.close() }
})

test('F062 AC-001：仅显式传 mode=verify 或采纳检视推荐卡时进入 verify', async () => {
  const h = await dispatchHarness({ f005: { facts: () => DEFAULT_FACTS } })
  try {
    const impl = await answered(h, 'm-1', 'implement', '写好了。')
    const verify = await sendMode(h, 'm-2', 'verify', [CLAUDE.comboRef], { subjectDispatchId: impl.dispatch_id })
    assert.deepEqual([verify.mode, verify.mode_source], ['verify', 'user'])
    assert.equal(reload(h, verify.dispatch_id).mode, 'verify')
  } finally { await h.f.close() }
})

test('F062 AC-001：任务内新会话继承同任务会话的默认行为，同键重试复用原派工', async () => {
  const h = await dispatchHarness({ f005: { facts: () => DEFAULT_FACTS } })
  const coordinator = new CoordinatorService({ ...h.f, comboFacts: async () => DEFAULT_FACTS }, h.dispatch)
  const lifecycle = new LifecycleService({ store: h.f.store, operations: h.f.operations, now: h.f.now, dispatch: h.dispatch, coordinator, executors: h.executors })
  try {
    await answered(h, 'm-sibling-discuss', 'discuss', '讨论方案')
    assert.ok(h.room.task_id)
    const input = { taskId: h.room.task_id, idempotencyKey: 'new-task-room', clientMessageId: 'm-task-room', body: '接着讨论', mentions: [{ comboRef: CODEX.comboRef }] }
    const started = await lifecycle.startRoom(input)
    assert.ok(!('code' in started) && started.send.ok)
    const first = started.send.dispatches[0]!
    assert.deepEqual([first.mode, first.mode_source], ['discuss', 'default'])

    await answered(h, 'm-sibling-implement', 'implement', '主会话开始实现')
    const retry = await lifecycle.startRoom(input)
    assert.ok(!('code' in retry) && retry.send.ok, '重试沿用原始派工行为，即使同任务会话已切换行为')
    assert.equal(retry.send.dispatches[0]!.dispatch_id, first.dispatch_id)

    const changed = await lifecycle.startRoom({ ...input, mode: 'implement' })
    assert.ok(!('code' in changed) && !changed.send.ok)
    assert.equal(changed.send.code, 'idempotency_conflict')
  } finally { await h.f.close() }
})
