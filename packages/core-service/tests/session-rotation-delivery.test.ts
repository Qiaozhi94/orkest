/**
 * F014 T026（spec FR-016 / DR-004 / AC-013；design §5 第 3、5–8 步；静默失效 #6 / #12 / #13）——交付消费请求。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { dispatchStartOperationIdOf, executionIdOf, pendingRotationOf } from '@qiaozhi/orkest-core-domain'
import type { Dispatch } from '@qiaozhi/orkest-core-domain'

import { ExecutorServiceError } from '@qiaozhi/orkest-contracts'

import type { ContextPreview } from '../src/logic.ts'
import { at, dispatchHarness } from './support/dispatch-harness.ts'
import { answered, delivered, executionOf, promptOf, reload, sendMode } from './support/mode-harness.ts'
import type { ModeHarness } from './support/mode-harness.ts'

async function harness(): Promise<ModeHarness> {
  const h = await dispatchHarness()
  h.executors.setCapabilities('codex', { resume: true })
  return h
}

const SUMMARY = '交接摘要：做到了第三步。'

async function rotated(h: ModeHarness): Promise<{ first: Dispatch; summary: Dispatch; session: string }> {
  const first = await answered(h, 'm-1', 'implement', '做完了')
  const r = await h.dispatch.rotateMemberSession({ roomId: h.room.room_id, participantId: first.target_participant_id, idempotencyKey: 'rot' }) as { ok: true; dispatch: Dispatch }
  assert.ok(r.ok)
  await h.elapse()
  const exec = executionOf(h, r.dispatch.dispatch_id)!
  h.executors.writeTurn(exec.executor_session_id, exec.execution_id, 'completed', SUMMARY)
  await h.emit(exec.executor_session_id, { kind: 'turn_completed', ...at() })
  await h.dispatch.idle()
  h.f.tick()
  assert.ok(h.f.store.get('participants', first.target_participant_id)?.session_rotation)
  return { first, summary: reload(h, r.dispatch.dispatch_id), session: exec.executor_session_id }
}

test('下一次普通派工：落新会话、带 rotated_from、session_summary_of 与固定角色 session_summary；提示里有摘要', async () => {
  const h = await harness()
  const { first, summary, session } = await rotated(h)
  const next = await delivered(h, 'm-2', 'implement')
  const exec = executionOf(h, next.dispatch_id)!
  assert.notEqual(exec.executor_session_id, session, '新会话')
  assert.equal(exec.rotated_from_session_id, session)
  assert.equal(next.session_summary_of, summary.dispatch_id)
  assert.equal(next.context_refs?.find(r => r.role === 'session_summary')?.id, summary.dispatch_id)
  assert.equal(next.context_refs?.find(r => r.role === 'session_summary')?.delivery, 'rendered')
  assert.match(promptOf(h, next.dispatch_id), new RegExp(SUMMARY, 'u'))
  assert.equal(pendingRotationOf(h.f.store.get('participants', first.target_participant_id)!, h.f.store.list('dispatches')), undefined, '已消费')
})

test('消费之后再下一次：续用新会话，不再换（从派工派生）', async () => {
  const h = await harness()
  await rotated(h)
  const a = await answered(h, 'm-2', 'implement', '继续了')
  const b = await delivered(h, 'm-3', 'implement')
  assert.equal(executionOf(h, b.dispatch_id)?.executor_session_id, executionOf(h, a.dispatch_id)?.executor_session_id)
  assert.equal(b.session_summary_of, undefined)
})

test('#12：session_summary_of 先写 handing_off intent；崩溃重启对账原样落盘，不会再换一次', async () => {
  const h = await harness()
  const { first, summary } = await rotated(h)
  const d = await sendMode(h, 'm-2', 'implement')
  h.executors.hold('start')
  const before = h.executors.entered.start
  h.timers.fireAll()
  for (let i = 0; i < 200 && h.executors.entered.start === before; i++) await new Promise(res => setTimeout(res, 1))
  const intent = h.f.operations.get(dispatchStartOperationIdOf(d.dispatch_id))?.intent as { session_summary_of?: string }
  assert.equal(intent.session_summary_of, summary.dispatch_id, '先写 intent')
  const exe = executionIdOf(d.dispatch_id)
  const session = h.executors.calls.start.at(-1)!.sessionId!
  h.executors.writeTurn(session, exe, 'open')
  const r = await h.restart()
  try {
    const after = r.f.store.get('dispatches', d.dispatch_id)
    assert.ok(after?.submitted_at, '对账判为已交付')
    assert.equal(after?.session_summary_of, summary.dispatch_id, '原样落盘')
    assert.equal(pendingRotationOf(r.f.store.get('participants', first.target_participant_id)!, r.f.store.list('dispatches')), undefined, '不会再换一次')
  } finally { await r.f.close() }
})

test('start_interrupted 后请求仍待生效：那次中断没交付任何内容，下一次照常换', async () => {
  const h = await harness()
  const { first, summary } = await rotated(h)
  const d = await sendMode(h, 'm-2', 'implement')
  h.executors.hold('start')
  const before = h.executors.entered.start
  h.timers.fireAll()
  for (let i = 0; i < 200 && h.executors.entered.start === before; i++) await new Promise(res => setTimeout(res, 1))
  const r = await h.restart() // 日志里没有锚点 → start_interrupted
  try {
    const after = r.f.store.get('dispatches', d.dispatch_id)
    assert.equal(after?.failure_code, 'start_interrupted')
    assert.equal(after?.session_summary_of, undefined)
    assert.equal(pendingRotationOf(r.f.store.get('participants', first.target_participant_id)!, r.f.store.list('dispatches'))?.summary_dispatch_id, summary.dispatch_id)
  } finally { await r.f.close() }
})

test('#6：摘要读不出 → 该派工 missing_source 显式失败，不退回无摘要新会话；请求作废；之后续用旧会话', async () => {
  const h = await harness()
  const { first, session } = await rotated(h)
  h.executors.failLogRead(session) // 让摘要回答读不出：旧会话日志坏了
  const d = await delivered(h, 'm-2', 'implement')
  assert.equal(d.state, 'failed')
  assert.equal(d.failure_code, 'missing_source')
  assert.match(d.failure_detail ?? '', /交接摘要读不出，已取消换会话/u)
  assert.equal(h.executors.calls.start.filter(c => c.executionId === executionIdOf(d.dispatch_id)).length, 0, '没有发出')
  assert.ok(h.f.store.get('participants', first.target_participant_id)?.session_rotation?.voided_at !== undefined, '作废')
  const next = await delivered(h, 'm-3', 'implement')
  assert.equal(executionOf(h, next.dispatch_id)?.executor_session_id, session, '回到续用旧会话')
})

test('摘要派工有待生效请求时仍续用旧会话，不消费请求、不带摘要', async () => {
  const h = await harness()
  const { first, summary, session } = await rotated(h)
  const again = await h.dispatch.rotateMemberSession({ roomId: h.room.room_id, participantId: first.target_participant_id, idempotencyKey: 'rot-2' }) as { ok: true; dispatch: Dispatch }
  assert.ok(again.ok)
  await h.elapse()
  assert.equal(executionOf(h, again.dispatch.dispatch_id)?.executor_session_id, session)
  assert.equal(reload(h, again.dispatch.dispatch_id).session_summary_of, undefined)
  assert.equal(pendingRotationOf(h.f.store.get('participants', first.target_participant_id)!, h.f.store.list('dispatches'))?.summary_dispatch_id, summary.dispatch_id)
})

test('摘要派工：旧会话接管失败 → session_unavailable（经 assembly_failed，不落 start_rejected），不换新会话', async () => {
  const h = await harness()
  const first = await answered(h, 'm-1', 'implement', '做完了')
  const r = await h.dispatch.rotateMemberSession({ roomId: h.room.room_id, participantId: first.target_participant_id, idempotencyKey: 'rot' }) as { ok: true; dispatch: Dispatch }
  const session = executionOf(h, first.dispatch_id)!.executor_session_id
  h.executors.setAlive(session, false)
  h.executors.failTakeoverWith(session, new ExecutorServiceError({ code: 'protocol', message: '进程拉不起来' }))
  const startsBefore = h.executors.calls.start.length
  await h.elapse()
  const d = reload(h, r.dispatch.dispatch_id)
  assert.equal(d.state, 'failed')
  assert.equal(d.failure_code, 'session_unavailable')
  assert.equal(h.executors.calls.start.length, startsBefore, '不换新会话')
})


test('F014-CODE-006：预览与交付同口径——待生效的换会话，预览带摘要；撤销后不再带', async () => {
  const h = await harness()
  const { first } = await rotated(h)
  const pid = first.target_participant_id
  const previewRoles = async (): Promise<readonly string[]> => {
    const r = await h.dispatch.previewContext({ roomId: h.room.room_id, target: { participantId: pid }, mode: 'implement' }) as ContextPreview
    return r.groups.map(g => g.role)
  }
  assert.ok((await previewRoles()).includes('session_summary'), '预览应带摘要')
  await h.dispatch.cancelSessionRotation({ roomId: h.room.room_id, participantId: pid })
  assert.equal((await previewRoles()).includes('session_summary'), false, '撤销后不再带')
})
