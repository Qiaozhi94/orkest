/**
 * F016 T014（`FR-010`, `AC-012`；design §5「轨道检查」）——测试轨派工不得看到实现轨。
 *
 * 装配完成后、写 handing_off intent 前：`track === 'test'` 的派工，装配里有来自实现轨的回答（`track === 'impl'`，或无轨道但不属本验证
 * 实例且行为为实现 / 检视的派工）、或要续用这类派工的会话 → `track_violation`（以返回值结算，#13；不去掉引用）。同一步算
 * `cross_track_same_combo`：绑定开发实例里与本派工同执行组合的实现派工 id，非空即先写 intent 再落盘（不阻断）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { BEHAVIOR_COMBO, executionIdOf, handoffSuggestionIdOf } from '@qiaozhi/orkest-core-domain'
import type { Dispatch } from '@qiaozhi/orkest-core-domain'

import { CLAUDE, CODEX, DEFAULT_FACTS, dispatchHarness } from './support/dispatch-harness.ts'

type H = Awaited<ReturnType<typeof dispatchHarness>>
const later = (iso: string, s: number) => new Date(Date.parse(iso) + s * 1000).toISOString()

async function settledInVerify(h: H, base: Dispatch, id: string, node: string, mode: Dispatch['mode'], s: number, bound: string, args: Record<string, unknown>) {
  const { source_message_id: _src, ...rest } = base
  const d: Dispatch = {
    ...rest, dispatch_id: id, idempotency_key: id, state: 'settled', settled_at: later(base.created_at, s), submitted_at: later(base.created_at, s - 1), mode,
    target_participant_id: `par_${id}`, behavior_combo_instance_id: 'bci:dsp_design', behavior_node_id: node, behavior_combo_def_version: BEHAVIOR_COMBO.verify.version,
    track: 'test', behavior_bound_instance_id: bound,
  }
  await h.f.store.put('dispatches', d)
  const exe = executionIdOf(id)
  await h.f.store.put('executions', { execution_id: exe, dispatch_id: id, sequence: 1, executor_id: 'codex', runtime_id: 'local', executor_session_id: `ses-${id}`, observed_state: 'completed', cold_start: true, last_observed_at: d.settled_at as string, host_tools_available: ['handoff'] })
  h.executors.writeTurn(`ses-${id}`, exe, 'completed', `${id} 的回答`)
  await h.f.store.put('handoff_suggestions', { id: handoffSuggestionIdOf(exe, 1), dispatch_id: id, execution_id: exe, call_seq: 1, args, verdict: 'accepted', reasons: [], observed_via: 'callback', created_at: d.settled_at as string })
}

/** 开发实例：夹具派工（Codex 默认成员实现，已结算、回答可读）；验证实例：设计（与给定节点之前的）已结算、绑定开发实例。 */
async function scenario(upTo: 'design' | 'impl') {
  const h = await dispatchHarness({ f005: { facts: () => DEFAULT_FACTS } })
  const ids = await h.dispatched()
  const exec = h.f.store.list('executions').find(e => e.dispatch_id === ids.dispatchId)!
  h.executors.writeTurn(exec.executor_session_id, exec.execution_id, 'completed', '开发实现的回答：改了 auth.ts')
  await h.emit(exec.executor_session_id, { kind: 'turn_completed', at: 0, elapsedMs: 0 })
  await h.dispatch.idle()
  h.f.tick()
  const real = h.f.store.get('dispatches', ids.dispatchId)!
  const bound = real.behavior_combo_instance_id as string
  await settledInVerify(h, real, 'dsp_design', 'design', 'implement', 10, bound, { action: 'next_member', mode: 'implement', reason: 'r' })
  if (upTo === 'impl') await settledInVerify(h, real, 'dsp_impl', 'impl', 'implement', 20, bound, { action: 'next_member', mode: 'verify', reason: 'r' })
  return { h, real }
}

test('测试轨派给开发实现的同一成员：装配会带上实现轨的回答 / 续用其会话 → track_violation，不交付', async () => {
  const { h, real } = await scenario('design')
  try {
    const r = await h.dispatch.send({ roomId: h.room.room_id, clientMessageId: 'm-t', body: '按设计写测试', mentions: [{ comboRef: CODEX.comboRef }], mode: 'implement', comboInstanceId: 'bci:dsp_design' })
    assert.ok(r.ok, JSON.stringify(r))
    await h.elapse()
    const d = h.f.store.get('dispatches', r.dispatches[0]!.dispatch_id)!
    assert.equal(d.target_participant_id, real.target_participant_id, '同一成员')
    assert.deepEqual([d.track, d.state, d.failure_code], ['test', 'failed', 'track_violation'])
    assert.equal(h.executors.calls.continue.some(c => c.executionId === executionIdOf(d.dispatch_id)) || h.executors.calls.start.some(c => c.executionId === executionIdOf(d.dispatch_id)), false)
  } finally { await h.f.close() }
})

test('F016-CODE-025 只靠回答一半：冷启动编号成员（新会话）检视实现轨派工 → 装配带实现轨回答即 track_violation', async () => {
  const { h, real } = await scenario('impl')
  try {
    const r = await h.dispatch.send({ roomId: h.room.room_id, clientMessageId: 'm-va', body: '检视开发实现', mentions: [{ comboRef: CODEX.comboRef }], mode: 'verify', subjectDispatchId: real.dispatch_id, comboInstanceId: 'bci:dsp_design' })
    assert.ok(r.ok, JSON.stringify(r))
    await h.elapse()
    const d = h.f.store.get('dispatches', r.dispatches[0]!.dispatch_id)!
    assert.notEqual(d.target_participant_id, real.target_participant_id, '新编号成员、新会话：续用会话一半不触发')
    assert.deepEqual([d.track, d.state, d.failure_code], ['test', 'failed', 'track_violation'])
  } finally { await h.f.close() }
})

test('F016-CODE-025 只靠续用会话一半：派给开发实现的同一成员、收窄去掉其回答 → 续用其会话仍 track_violation', async () => {
  const { h, real } = await scenario('design')
  try {
    const r = await h.dispatch.send({
      roomId: h.room.room_id, clientMessageId: 'm-ts', body: '按设计写测试', mentions: [{ comboRef: CODEX.comboRef }], mode: 'implement', comboInstanceId: 'bci:dsp_design',
      override: { removed: [{ kind: 'answer', id: real.dispatch_id }] },
    })
    assert.ok(r.ok, JSON.stringify(r))
    await h.elapse()
    const d = h.f.store.get('dispatches', r.dispatches[0]!.dispatch_id)!
    assert.equal(d.target_participant_id, real.target_participant_id, '同一成员（续用其会话）')
    assert.deepEqual([d.track, d.state, d.failure_code], ['test', 'failed', 'track_violation'])
  } finally { await h.f.close() }
})

test('F016-CODE-017：实现轨推荐确认写下的消息（成员起草的交接正文）进了测试轨的历史 → track_violation；用户自己的消息不算', async () => {
  const { h, real } = await scenario('design')
  try {
    const rec = await h.dispatch.propose({
      roomId: h.room.room_id, origin: 'member_recommended', sourceId: 'hs-impl', parentDispatchId: real.dispatch_id, comboRef: CODEX.comboRef, mode: 'implement',
      instruction: '实现细节：auth.ts 里把 token 校验挪到中间件', recommendation: { source: 'member', suggestion_id: 'hs-impl', action: 'next_member', rule: 'member_handoff', reason: 'r' },
    }) as Dispatch
    const confirmed = await h.dispatch.startProposed(rec.dispatch_id, { idempotencyKey: 'c-impl' })
    assert.ok(!('ok' in confirmed), JSON.stringify(confirmed))
    await h.elapse()
    assert.equal(h.f.store.get('dispatches', rec.dispatch_id)?.track, undefined, '开发实例里的实现派工（实现轨）')
    const r = await h.dispatch.send({ roomId: h.room.room_id, clientMessageId: 'm-tm', body: '按设计写测试', mentions: [{ comboRef: CLAUDE.comboRef }], mode: 'implement', comboInstanceId: 'bci:dsp_design' })
    assert.ok(r.ok, JSON.stringify(r))
    await h.elapse()
    const d = h.f.store.get('dispatches', r.dispatches[0]!.dispatch_id)!
    assert.deepEqual([d.track, d.state, d.failure_code], ['test', 'failed', 'track_violation'])
  } finally { await h.f.close() }
})

test('F016-CODE-017 对照：历史里只有用户消息（触发实现轨派工的用户消息是需求类来源）→ 不违例', async () => {
  const { h } = await scenario('design')
  try {
    const r = await h.dispatch.send({ roomId: h.room.room_id, clientMessageId: 'm-tu', body: '按设计写测试', mentions: [{ comboRef: CLAUDE.comboRef }], mode: 'implement', comboInstanceId: 'bci:dsp_design' })
    assert.ok(r.ok, JSON.stringify(r))
    await h.elapse()
    const d = h.f.store.get('dispatches', r.dispatches[0]!.dispatch_id)!
    assert.ok((d.context_refs ?? []).some(x => x.kind === 'message' && x.role === 'history'), '历史里有触发开发实现的用户消息')
    assert.deepEqual([d.track, d.state], ['test', 'submitted'], d.failure_code)
  } finally { await h.f.close() }
})

test('测试轨的检视（冷启动编号成员）：不违例；与绑定开发实例的实现同组合 → cross_track_same_combo 先入 intent 再落盘', async () => {
  const { h, real } = await scenario('impl')
  try {
    const r = await h.dispatch.send({ roomId: h.room.room_id, clientMessageId: 'm-v', body: '检视测试', mentions: [{ comboRef: CODEX.comboRef }], mode: 'verify', subjectDispatchId: 'dsp_impl', comboInstanceId: 'bci:dsp_design' })
    assert.ok(r.ok, JSON.stringify(r))
    await h.elapse()
    const d = h.f.store.get('dispatches', r.dispatches[0]!.dispatch_id)!
    assert.equal(d.state, 'submitted', d.failure_code)
    assert.deepEqual(d.cross_track_same_combo, [real.dispatch_id])
    const op = h.f.store.list('operations').find(o => o.dispatch_id === d.dispatch_id && o.kind === 'dispatch_start')
    assert.deepEqual((op?.intent as { cross_track_same_combo?: string[] } | undefined)?.cross_track_same_combo, [real.dispatch_id], '先入 intent')
  } finally { await h.f.close() }
})
