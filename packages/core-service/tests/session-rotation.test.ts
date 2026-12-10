/**
 * F014 T025（spec FR-016 / AC-013 / DR-004；design §5「带摘要换会话」）——发起：校验、摘要派工的形状与会话、结算才写请求、撤销幂等、重启补写。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { executionIdOf, pendingRotationOf } from '@qiaozhi/orkest-core-domain'
import type { Dispatch } from '@qiaozhi/orkest-core-domain'

import { applySummaryOutcome, SESSION_SUMMARY_INSTRUCTION } from '../src/session-rotation.ts'
import { ZCODE, at, dispatchHarness } from './support/dispatch-harness.ts'
import { answered, delivered, executionOf, promptOf, reload } from './support/mode-harness.ts'
import type { ModeHarness } from './support/mode-harness.ts'

async function harness(): Promise<ModeHarness> {
  const h = await dispatchHarness()
  h.executors.setCapabilities('codex', { resume: true })
  return h
}

type Rotate = { ok: true; dispatch: Dispatch } | { ok: false; code: string; message: string }

const rotate = (h: ModeHarness, participantId: string, key = 'rot-1'): Promise<Rotate> =>
  h.dispatch.rotateMemberSession({ roomId: h.room.room_id, participantId, idempotencyKey: key }) as Promise<Rotate>

const participantOf = (h: ModeHarness, id: string) => h.f.store.get('participants', id)

async function finishSummary(h: ModeHarness, d: Dispatch, answer = '交接摘要：目标……'): Promise<Dispatch> {
  await h.elapse()
  const exec = executionOf(h, d.dispatch_id)
  assert.ok(exec, `摘要派工未交付：${reload(h, d.dispatch_id).state} ${reload(h, d.dispatch_id).failure_code ?? ''}`)
  h.executors.writeTurn(exec.executor_session_id, exec.execution_id, 'completed', answer)
  await h.emit(exec.executor_session_id, { kind: 'turn_completed', ...at() })
  await h.dispatch.idle()
  h.f.tick()
  return reload(h, d.dispatch_id)
}

test('发起：摘要派工 origin=user、purpose、讨论、固定指令、续用旧会话、不写用户消息、不归入行为组合', async () => {
  const h = await harness()
  const first = await answered(h, 'm-1', 'implement', '做完了')
  const messagesBefore = h.f.store.list('messages').length
  const r = await rotate(h, first.target_participant_id)
  assert.ok(r.ok, r.ok ? '' : r.message)
  assert.equal(r.dispatch.origin, 'user')
  assert.equal(r.dispatch.purpose, 'session_summary')
  assert.equal(r.dispatch.mode, 'discuss')
  assert.equal(r.dispatch.instruction, SESSION_SUMMARY_INSTRUCTION)
  assert.equal(r.dispatch.source_message_id, undefined)
  assert.equal(r.dispatch.behavior_combo_instance_id, undefined)
  assert.equal(h.f.store.list('messages').length, messagesBefore, '不是用户消息')
  await h.elapse()
  const exec = executionOf(h, r.dispatch.dispatch_id)
  assert.equal(exec?.executor_session_id, executionOf(h, first.dispatch_id)?.executor_session_id, '在旧会话里写')
  assert.match(promptOf(h, r.dispatch.dispatch_id), /交接摘要/u)
})

test('幂等：同一 key 不建第二条', async () => {
  const h = await harness()
  const first = await answered(h, 'm-1', 'implement', '做完了')
  const a = await rotate(h, first.target_participant_id)
  const b = await rotate(h, first.target_participant_id)
  assert.ok(a.ok && b.ok)
  assert.equal(a.dispatch.dispatch_id, b.dispatch.dispatch_id)
})

test('拒绝：有在飞执行（participant_busy）、成员不存在、还没有会话、resume=false、作用域不可写', async () => {
  const h = await harness()
  const busy = await delivered(h, 'm-1', 'implement')
  const r1 = await rotate(h, busy.target_participant_id)
  assert.equal(r1.ok === false && r1.code, 'participant_busy')
  assert.match(r1.ok === false ? r1.message : '', /等当前执行结束/u)
  const r2 = await rotate(h, 'par_nobody', 'k2')
  assert.equal(r2.ok === false && r2.code, 'participant_not_found')

  const z = await dispatchHarness()
  z.executors.register('zcode')
  const done = await answered(z, 'm-1', 'implement', '好了', [ZCODE.comboRef])
  z.executors.setCapabilities('zcode', { resume: false })
  const r3 = await rotate(z, done.target_participant_id)
  assert.equal(r3.ok === false && r3.code, 'resume_unsupported')
  assert.match(r3.ok === false ? r3.message : '', /不能跨进程续接/u)
})

test('F014-CODE-022 / #40：作用域有进行中的生命周期操作时拒绝发起，不留下摘要派工', async () => {
  const h = await harness()
  const first = await answered(h, 'm-1', 'implement', '做完了')
  await h.f.store.put('operations', {
    operation_id: 'opl_hold', kind: 'lifecycle', state: 'pending', phase: 'closing', created_at: h.f.now(),
    intent: { action: 'close', scope: { roomId: h.room.room_id }, request: { roomId: h.room.room_id }, targets: {} },
  } as never)
  const r = await rotate(h, first.target_participant_id, 'rot-gate')
  assert.equal(r.ok === false && r.code, 'scope_closing')
  assert.equal(h.f.store.list('dispatches').some(d => d.purpose === 'session_summary'), false)
})

test('结算为 completed 才写请求；待生效从派工派生；被覆盖的旧请求让位', async () => {
  const h = await harness()
  const first = await answered(h, 'm-1', 'implement', '做完了')
  const pid = first.target_participant_id
  const r = await rotate(h, pid)
  assert.ok(r.ok)
  assert.equal(participantOf(h, pid)?.session_rotation, undefined, '发起时不写')
  await finishSummary(h, r.dispatch)
  const rotation = participantOf(h, pid)?.session_rotation
  assert.equal(rotation?.summary_dispatch_id, r.dispatch.dispatch_id)
  assert.equal(pendingRotationOf(participantOf(h, pid)!, h.f.store.list('dispatches'))?.summary_dispatch_id, r.dispatch.dispatch_id)
})

test('摘要失败 / 停止：不写请求，成员照旧续用旧会话', async () => {
  const h = await harness()
  const first = await answered(h, 'm-1', 'implement', '做完了')
  const pid = first.target_participant_id
  const r = await rotate(h, pid)
  assert.ok(r.ok)
  await h.elapse()
  const exec = executionOf(h, r.dispatch.dispatch_id)!
  h.executors.writeTurn(exec.executor_session_id, exec.execution_id, 'error')
  await h.emit(exec.executor_session_id, { kind: 'error', code: 'protocol', message: '坏了', ...at() })
  await h.dispatch.idle()
  assert.equal(reload(h, r.dispatch.dispatch_id).state, 'failed')
  assert.equal(participantOf(h, pid)?.session_rotation, undefined)
  const next = await answered(h, 'm-2', 'implement', '继续')
  assert.equal(executionOf(h, next.dispatch_id)?.executor_session_id, exec.executor_session_id)

  const s = await rotate(h, pid, 'rot-2')
  assert.ok(s.ok)
  await h.elapse()
  const e2 = h.f.store.get('executions', executionIdOf(s.dispatch.dispatch_id))!
  await h.dispatch.stop(s.dispatch.dispatch_id)
  await h.emit(e2.executor_session_id, { kind: 'status', state: 'stopped', ...at() })
  await h.dispatch.idle()
  assert.equal(participantOf(h, pid)?.session_rotation, undefined, '停止也不写')
})

test('摘要结果未知（执行被中断 / 观测不到）：即使派工已结算也不写请求（FR-016 / AC-013）', async () => {
  for (const observed of ['interrupted', 'unknown'] as const) {
    const h = await harness()
    const first = await answered(h, 'm-1', 'implement', '做完了')
    const pid = first.target_participant_id
    const r = await rotate(h, pid)
    assert.ok(r.ok)
    const settled = await finishSummary(h, r.dispatch)
    const exec = executionOf(h, settled.dispatch_id)!
    const { session_rotation: _gone, ...bare } = participantOf(h, pid)!
    await h.f.store.put('participants', bare)
    await h.f.store.put('executions', { ...exec, observed_state: observed })
    await applySummaryOutcome({ store: h.f.store, now: () => new Date().toISOString() }, settled)
    assert.equal(participantOf(h, pid)?.session_rotation, undefined, `${observed} 不算摘要成功`)
    const positive = { ...exec, observed_state: 'completed' as const }
    await h.f.store.put('executions', positive)
    await applySummaryOutcome({ store: h.f.store, now: () => new Date().toISOString() }, settled)
    assert.equal(participantOf(h, pid)?.session_rotation?.summary_dispatch_id, settled.dispatch_id, '正对照：completed 才写')
    await h.f.close()
  }
})

test('撤销：写 voided_at、幂等；没有请求时也不报错', async () => {
  const h = await harness()
  const first = await answered(h, 'm-1', 'implement', '做完了')
  const pid = first.target_participant_id
  const none = await h.dispatch.cancelSessionRotation({ roomId: h.room.room_id, participantId: pid })
  assert.equal((none as { ok: boolean }).ok, true)
  const r = await rotate(h, pid)
  assert.ok(r.ok)
  await finishSummary(h, r.dispatch)
  await h.dispatch.cancelSessionRotation({ roomId: h.room.room_id, participantId: pid })
  const voided = participantOf(h, pid)?.session_rotation?.voided_at
  assert.ok(voided !== undefined)
  h.f.tick()
  await h.dispatch.cancelSessionRotation({ roomId: h.room.room_id, participantId: pid })
  assert.equal(participantOf(h, pid)?.session_rotation?.voided_at, voided, '幂等')
  assert.equal(pendingRotationOf(participantOf(h, pid)!, h.f.store.list('dispatches')), undefined)
})

test('崩溃补写：摘要已 settled 而请求没写（通知前崩溃）→ 重启后补上，已撤销的不复活', async () => {
  const h = await harness()
  const first = await answered(h, 'm-1', 'implement', '做完了')
  const pid = first.target_participant_id
  const r = await rotate(h, pid)
  assert.ok(r.ok)
  await finishSummary(h, r.dispatch)
  // 模拟通知前崩溃：把写下的请求抹掉再重启。
  const { session_rotation: _gone, ...bare } = participantOf(h, pid)!
  await h.f.store.put('participants', bare)
  const r2 = await h.restart()
  assert.equal(r2.f.store.get('participants', pid)?.session_rotation?.summary_dispatch_id, r.dispatch.dispatch_id)
  await r2.dispatch.cancelSessionRotation({ roomId: h.room.room_id, participantId: pid })
  assert.ok(r2.f.store.get('participants', pid)?.session_rotation?.voided_at !== undefined, '撤销写下')
  const r3 = await h.restart() // restart 自己会关上一个实例
  try {
    assert.ok(r3.f.store.get('participants', pid)?.session_rotation?.voided_at !== undefined, '撤销不被补写覆盖')
  } finally { await r3.f.close() }
})
