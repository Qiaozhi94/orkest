/**
 * T038 — 在飞成员再次被 @（spec FR-011 / DR-011 / FR-007；AC-016 / AC-006）。
 *
 * 在飞 = 以该成员为目标的非终态 Dispatch（pending_start / submitted）。可引导（submitted、执行 running /
 * waiting_approval、steer_followup = true）→ 写消息 + 每个目标一条 steer operation + F002 steer；其余 → 整条拒绝、
 * 什么都不写。一条消息只要有一个在飞成员不可引导就整条拒绝。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { steerRejectedEvent } from '@qiaozhi/orkest-contracts'
import { defaultMemberIdOf, dispatchStartOperationIdOf, executionIdOf, roomTimeline } from '@qiaozhi/orkest-core-domain'
import type { ObservedState } from '@qiaozhi/orkest-core-domain'

import { CLAUDE, CODEX, ZCODE, at, dispatchHarness } from './support/dispatch-harness.ts'

type H = Awaited<ReturnType<typeof dispatchHarness>>

async function writes(h: H) {
  return { messages: h.f.store.list('messages').length, dispatches: h.f.store.list('dispatches').length, ops: h.f.store.list('operations').length }
}

/** 让某个执行处于指定观测状态（绕过事件，直接构造场景）。 */
async function force(h: H, executionId: string, observed: ObservedState): Promise<void> {
  const e = h.f.store.get('executions', executionId)!
  await h.f.store.put('executions', { ...e, observed_state: observed })
}

test('running + steer_followup = true：写消息并登记一条 steer operation，经 F002 steer 投递，不建新 Dispatch', async () => {
  const h = await dispatchHarness()
  try {
    h.executors.setCapabilities('codex', { steer_followup: true })
    const { sessionId } = await h.dispatched()
    await h.emit(sessionId, { kind: 'text', delta: '…', ...at(1) })
    const r = await h.send('m-2', '@codex 顺便加卸载段')
    assert.ok(r.ok)
    assert.equal(r.dispatches.length, 0)
    assert.equal(r.steers.length, 1)
    assert.deepEqual(h.executors.calls.steer, [{ sessionId, message: '@codex 顺便加卸载段' }])
    const op = h.f.operations.get(r.steers[0]!.operationId)!
    assert.deepEqual([op.kind, op.state, op.outcome, op.message_id, op.participant_id], ['steer', 'settled', 'delivered', r.message.message_id, defaultMemberIdOf(h.room.room_id, CODEX.comboRef)])
    assert.equal(h.f.store.list('dispatches').length, 1)
  } finally { await h.f.close() }
})

test('waiting_approval 同样可引导', async () => {
  const h = await dispatchHarness()
  try {
    h.executors.setCapabilities('codex', { steer_followup: true })
    const { executionId } = await h.dispatched()
    await force(h, executionId, 'waiting_approval')
    const r = await h.send('m-2', '@codex 补一句')
    assert.ok(r.ok && r.steers.length === 1)
  } finally { await h.f.close() }
})

test('steer_followup = false（zcode）：整条拒绝，写明「不支持引导追加」、不写「后续版本」，什么都不写', async () => {
  const h = await dispatchHarness()
  try {
    h.executors.setCapabilities('zcode', { steer_followup: false })
    const { executionId } = await h.dispatched('m-1', '@zcode 干活', [ZCODE.comboRef])
    await force(h, executionId, 'running')
    const before = await writes(h)
    const r = await h.send('m-2', '@zcode 再补一句', [ZCODE.comboRef])
    assert.equal(r.ok, false)
    if (!r.ok) { assert.equal(r.code, 'member_in_flight'); assert.match(r.message, /zcode 不支持引导追加/); assert.doesNotMatch(r.message, /后续版本/) }
    assert.deepEqual(await writes(h), before)
    assert.deepEqual(h.executors.calls.steer, [])
  } finally { await h.f.close() }
})

test('执行仍在 starting：整条拒绝（正在启动）', async () => {
  const h = await dispatchHarness()
  try {
    h.executors.setCapabilities('codex', { steer_followup: true })
    await h.dispatched()
    const r = await h.send('m-2', '@codex 补一句')
    assert.equal(r.ok, false)
    if (!r.ok) assert.match(r.message, /正在启动/)
  } finally { await h.f.close() }
})

test('执行状态未知（unknown）：整条拒绝并提示先重新探测或放弃', async () => {
  const h = await dispatchHarness()
  try {
    h.executors.setCapabilities('codex', { steer_followup: true })
    const { executionId } = await h.dispatched()
    await force(h, executionId, 'unknown')
    const r = await h.send('m-2', '@codex 补一句')
    assert.equal(r.ok, false)
    if (!r.ok) assert.match(r.message, /状态未知/)
  } finally { await h.f.close() }
})

test('多 @：在飞可引导的成员登记引导，不在飞的成员照常派工，只写一条消息', async () => {
  const h = await dispatchHarness()
  try {
    h.executors.setCapabilities('codex', { steer_followup: true })
    const { executionId } = await h.dispatched()
    await force(h, executionId, 'running')
    const r = await h.send('m-2', '@codex @claude 一起看', [CODEX.comboRef, CLAUDE.comboRef])
    assert.ok(r.ok)
    assert.deepEqual([r.steers.length, r.dispatches.length], [1, 1])
    assert.equal(r.dispatches[0]?.target_participant_id, defaultMemberIdOf(h.room.room_id, CLAUDE.comboRef))
    assert.equal(h.f.store.list('messages').length, 2)
  } finally { await h.f.close() }
})

test('多 @：只要有一个在飞成员不可引导，整条拒绝，另一个成员也不派工', async () => {
  const h = await dispatchHarness()
  try {
    h.executors.setCapabilities('codex', { steer_followup: false })
    const { executionId } = await h.dispatched()
    await force(h, executionId, 'running')
    const before = await writes(h)
    const r = await h.send('m-2', '@codex @claude 一起看', [CODEX.comboRef, CLAUDE.comboRef])
    assert.equal(r.ok, false)
    assert.deepEqual(await writes(h), before)
  } finally { await h.f.close() }
})

test('一条消息同时引导两个在飞成员：各有一条 steer operation', async () => {
  const h = await dispatchHarness()
  try {
    h.executors.setCapabilities('codex', { steer_followup: true })
    h.executors.setCapabilities('claude-code', { steer_followup: true })
    const r0 = await h.send('m-1', '@codex @claude 各看一遍', [CODEX.comboRef, CLAUDE.comboRef])
    assert.ok(r0.ok)
    await h.elapse()
    for (const d of r0.dispatches) await force(h, executionIdOf(d.dispatch_id), 'running')
    const r = await h.send('m-2', '@codex @claude 都补一句', [CODEX.comboRef, CLAUDE.comboRef])
    assert.ok(r.ok)
    assert.equal(r.steers.length, 2)
    assert.equal(new Set(r.steers.map(s => s.operationId)).size, 2)
    assert.equal(h.executors.calls.steer.length, 2)
  } finally { await h.f.close() }
})

test('F002 拒绝引导：消息照常写入，steer operation 落 failed(拒绝码)，结果可见', async () => {
  const h = await dispatchHarness()
  try {
    h.executors.setCapabilities('codex', { steer_followup: true })
    const { executionId } = await h.dispatched()
    await force(h, executionId, 'running')
    h.executors.reject('steer', 'not_deliverable')
    const r = await h.send('m-2', '@codex 补一句')
    assert.ok(r.ok)
    const op = h.f.operations.get(r.steers[0]!.operationId)!
    assert.deepEqual([op.state, op.outcome], ['failed', 'not_deliverable'])
  } finally { await h.f.close() }
})

test('放弃 unknown 的执行：Dispatch → failed(unreachable)，ExecutionRef 保持 unknown；之后同一成员可再被 @', async () => {
  const h = await dispatchHarness()
  try {
    const first = await h.dispatched()
    await force(h, first.executionId, 'unknown')
    const abandoned = await h.dispatch.abandon(first.executionId)
    assert.equal('state' in abandoned ? `${abandoned.state}/${abandoned.failure_code}` : abandoned.code, 'failed/unreachable')
    assert.equal(h.f.store.get('executions', first.executionId)?.observed_state, 'unknown', '观测缓存不伪造结论')
    h.executors.setAlive(first.sessionId, false)
    h.executors.failTakeover(first.sessionId)
    const r = await h.send('m-2', '@codex 重新来')
    assert.ok(r.ok && r.dispatches.length === 1, '成员不再在飞，可再次派工')
    await h.elapse()
    const newExec = h.f.store.get('executions', executionIdOf(r.dispatches[0]!.dispatch_id))
    assert.equal(newExec?.rotated_from_session_id, first.sessionId, '原会话不可续用时换新会话')
  } finally { await h.f.close() }
})

test('CODE-009：放弃 unknown 后原会话可达 → 续派到同一会话，新一轮事件归属新执行并正常结算（旧的 unknown 不再吞事件）', async () => {
  const h = await dispatchHarness()
  try {
    const first = await h.dispatched()
    await force(h, first.executionId, 'unknown')
    await h.dispatch.abandon(first.executionId)
    h.executors.setAlive(first.sessionId, true)
    const r = await h.send('m-2', '@codex 重新来')
    assert.ok(r.ok && r.dispatches.length === 1)
    await h.elapse()
    const dispatchId = r.dispatches[0]!.dispatch_id
    const newExecId = executionIdOf(dispatchId)
    assert.equal(h.f.store.get('executions', newExecId)?.executor_session_id, first.sessionId, '原会话可达时续用')
    await h.emit(first.sessionId, { kind: 'text', delta: '新一轮', ...at(10) })
    await h.emit(first.sessionId, { kind: 'turn_completed', ...at(11) })
    assert.equal(h.f.store.get('executions', newExecId)?.observed_state, 'completed', '新一轮事件归属新执行')
    assert.equal(h.f.store.get('dispatches', dispatchId)?.state, 'settled')
    assert.equal(h.f.store.get('executions', first.executionId)?.observed_state, 'unknown', '已放弃的执行不被新事件改写')
  } finally { await h.f.close() }
})

test('放弃一个并非 unknown 的执行：返回当前状态，不改动', async () => {
  const h = await dispatchHarness()
  try {
    const { executionId, dispatchId } = await h.dispatched()
    const r = await h.dispatch.abandon(executionId)
    assert.equal('state' in r ? r.state : r.code, 'submitted')
    assert.equal(h.f.store.get('dispatches', dispatchId)?.state, 'submitted')
  } finally { await h.f.close() }
})

// ------------------------------------------------ 补测：变异存活项

test('引导消息的 mentions 同样记录被引导的成员（消息正本完整）（补测）', async () => {
  const h = await dispatchHarness()
  try {
    h.executors.setCapabilities('codex', { steer_followup: true })
    const { executionId } = await h.dispatched()
    await force(h, executionId, 'running')
    const r = await h.send('m-2', '@codex 补一句')
    assert.ok(r.ok)
    assert.deepEqual(r.message.mentions, [defaultMemberIdOf(h.room.room_id, CODEX.comboRef)])
  } finally { await h.f.close() }
})

test('同一条引导只投递一次：该目标的 steer operation 已存在（重放）时不再调 F002 steer（补测）', async () => {
  const h = await dispatchHarness()
  try {
    h.executors.setCapabilities('codex', { steer_followup: true })
    const { executionId, dispatchId } = await h.dispatched()
    await force(h, executionId, 'running')
    const { messageIdOf, steerOperationIdOf } = await import('@qiaozhi/orkest-core-domain')
    const member = defaultMemberIdOf(h.room.room_id, CODEX.comboRef)
    const opId = steerOperationIdOf(messageIdOf(h.room.room_id, 'm-2'), member)
    await h.f.operations.begin({ operation_id: opId, kind: 'steer', participant_id: member, dispatch_id: dispatchId }, h.f.now())
    const r = await h.send('m-2', '@codex 补一句')
    assert.ok(r.ok)
    assert.deepEqual(h.executors.calls.steer, [], '已登记过的引导不二次投递')
  } finally { await h.f.close() }
})

test('CODE-014：交付前段（选会话）抛错——Dispatch 不得停在 pending_start：按 start_rejected 结算、operation failed，成员随即可再派', async () => {
  const h = await dispatchHarness()
  try {
    const first = await h.dispatched('m-1', '@codex 第一轮')
    await h.emit(first.sessionId, { kind: 'turn_completed', ...at(1) })
    h.executors.reject('sessionAlive', 'protocol')
    const r = await h.send('m-2', '@codex 续派')
    assert.ok(r.ok)
    await h.elapse()
    const d = h.f.store.get('dispatches', r.dispatches[0]!.dispatch_id)
    assert.deepEqual([d?.state, d?.failure_code], ['failed', 'protocol'])
    assert.equal(h.f.operations.get(dispatchStartOperationIdOf(d!.dispatch_id))?.state, 'failed')
    const again = await h.send('m-3', '@codex 再来')
    assert.equal(again.ok, true, '成员不再被锁在「正在启动」')
  } finally { await h.f.close() }
})

test('CODE-017：交付前段的非执行器错误（普通异常）不冒充执行器失败码——落 Core 自有的 start_interrupted；执行器分类错误仍沿用原码', async () => {
  const h = await dispatchHarness()
  try {
    const first = await h.dispatched('m-1', '@codex 第一轮')
    await h.emit(first.sessionId, { kind: 'turn_completed', ...at(1) })
    h.executors.throwOnSessionAlive(new Error('记录损坏'))
    const r = await h.send('m-2', '@codex 续派')
    assert.ok(r.ok)
    await h.elapse()
    const d = h.f.store.get('dispatches', r.dispatches[0]!.dispatch_id)
    assert.deepEqual([d?.state, d?.failure_code], ['failed', 'start_interrupted'])
  } finally { await h.f.close() }
})

/** 引导后本轮结束，再 @ 同一成员续派：返回续派 Dispatch 里以 rendered 下发的消息 id。 */
async function steerThenContinue(h: H, rejectSteer: boolean): Promise<{ steerMessageId: string; steerOpId: string; rendered: readonly string[] }> {
  h.executors.setCapabilities('codex', { steer_followup: true })
  const { sessionId } = await h.dispatched()
  await h.emit(sessionId, { kind: 'text', delta: '…', ...at(1) })
  const r = await h.send('m-2', '@codex 顺便加卸载段')
  assert.ok(r.ok && r.steers.length === 1)
  if (rejectSteer) await h.emit(sessionId, { ...steerRejectedEvent({ text: '@codex 顺便加卸载段', reason: 'busy' }), ...at(2) })
  await h.emit(sessionId, { kind: 'turn_completed', ...at(3) })
  const next = await h.send('m-3', '@codex 继续')
  assert.ok(next.ok && next.dispatches.length === 1)
  await h.elapse()
  const d = h.f.store.get('dispatches', next.dispatches[0]!.dispatch_id)!
  return { steerMessageId: r.message.message_id, steerOpId: r.steers[0]!.operationId, rendered: (d.context_refs ?? []).filter(x => x.delivery === 'rendered').map(x => x.id) }
}

test('F007-CODE-020：已送达的引导事后被执行器拒收 → operation 追加 delivery_revoked（outcome 不变）、活动副栏多一条事实；续派时该消息照常进上下文', async () => {
  const h = await dispatchHarness()
  try {
    const { steerMessageId, steerOpId, rendered } = await steerThenContinue(h, true)
    const op = h.f.operations.get(steerOpId)!
    assert.deepEqual([op.state, op.outcome, op.delivery_revoked_reason], ['settled', 'delivered', 'busy'])
    assert.ok(op.delivery_revoked_at !== undefined)
    assert.ok(rendered.includes(steerMessageId), '成员没看到的引导，续派时要补进上下文')
    assert.ok(roomTimeline(h.f.store.snapshot(), h.room.room_id).some(f => f.sourceKey === `op:${steerOpId}:revoked`))
  } finally { await h.f.close() }
})

test('F007-CODE-020 对照：引导未被拒收 → 视为该会话已看过，续派不重复下发', async () => {
  const h = await dispatchHarness()
  try {
    const { steerMessageId, steerOpId, rendered } = await steerThenContinue(h, false)
    assert.equal(h.f.operations.get(steerOpId)!.delivery_revoked_at, undefined)
    assert.equal(rendered.includes(steerMessageId), false)
  } finally { await h.f.close() }
})
