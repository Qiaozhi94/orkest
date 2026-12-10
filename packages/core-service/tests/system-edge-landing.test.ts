/**
 * F016 T043（`FR-010`, `AC-012`；design §5 推进机制 2）——检视通过沿系统出边落「执行」推荐。
 *
 * 「验证」实例的检视派工结算、`verdictOf === 'pass'`（成员 `done`）、当前节点的 pass 边是系统出边且指向非结束节点 → 按该边落推荐：
 * 来源 system_recommended（rule system_edge）、行为 = 目标节点行为（执行）、冷启动目标、系统指令模板、归属预置（同实例的执行节点、
 * 测试轨、沿用绑定）、`target_defaulted`；组合：检视组合的执行器在命令证据白名单内则沿用，否则目录里第一个白名单内的可用组合；
 * 都没有 → 不落推荐，派生 `verify_needs_user`。确定性 id，重跑不重复。开发组合的检视通过不受影响（pass → end）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { BEHAVIOR_COMBO, executionIdOf, handoffSuggestionIdOf } from '@qiaozhi/orkest-core-domain'
import type { Dispatch, ExecutionRef } from '@qiaozhi/orkest-core-domain'

import { ProjectionService } from '../src/logic.ts'
import type { ComboFact } from '../src/logic.ts'
import { CLAUDE, CODEX, DEFAULT_FACTS, dispatchHarness } from './support/dispatch-harness.ts'

async function scenario(reviewCombo: string, facts: readonly ComboFact[] = DEFAULT_FACTS) {
  const h = await dispatchHarness({ f005: { facts: () => facts } })
  const ids = await h.dispatched()
  const real = h.f.store.get('dispatches', ids.dispatchId)!
  // 检视不与夹具里那条派工同源（同一条消息的两个派工是并行组，提醒另行汇总）。
  const { source_message_id: _source, ...base } = real
  const ver = BEHAVIOR_COMBO.verify.version
  const settledAt = new Date(Date.parse(real.submitted_at ?? real.created_at) + 1000).toISOString()
  const review: Dispatch = {
    // 结算晚于夹具里那条真实派工的提交，否则提醒按「已推进」不出。
    ...base, dispatch_id: 'dsp_rev', idempotency_key: 'dsp_rev', state: 'settled', settled_at: settledAt, origin: 'user', mode: 'verify',
    combo_snapshot: { ...real.combo_snapshot, combo_ref: reviewCombo },
    behavior_combo_instance_id: 'bci:dsp_v0', behavior_node_id: 'review', behavior_combo_def_version: ver, track: 'test', behavior_bound_instance_id: 'bci:dsp_dev',
  }
  await h.f.store.put('dispatches', review)
  const exe: ExecutionRef = { execution_id: executionIdOf('dsp_rev'), dispatch_id: 'dsp_rev', sequence: 1, executor_id: 'codex', runtime_id: 'local', executor_session_id: 'ses-rev', observed_state: 'completed', cold_start: true, last_observed_at: real.created_at, host_tools_available: ['handoff'] }
  await h.f.store.put('executions', exe)
  await h.f.store.put('handoff_suggestions', {
    id: handoffSuggestionIdOf(exe.execution_id, 1), dispatch_id: 'dsp_rev', execution_id: exe.execution_id, call_seq: 1, args: { action: 'done', reason: '通过' },
    verdict: 'accepted', reasons: [], observed_via: 'callback', created_at: real.created_at,
  })
  return { h, review }
}

const children = (h: Awaited<ReturnType<typeof dispatchHarness>>) => h.f.store.list('dispatches').filter(d => d.parent_dispatch_id === 'dsp_rev')

test('检视组合在白名单内：沿用它落执行推荐（系统来源、冷启动、模板指令、归属预置、target_defaulted）；重跑不重复', async () => {
  const { h, review } = await scenario(CLAUDE.comboRef)
  await h.landing!.land(review)
  await h.landing!.land(review)
  const recs = children(h)
  assert.equal(recs.length, 1)
  const [rec] = recs
  assert.deepEqual([rec?.state, rec?.origin, rec?.mode, rec?.combo_snapshot.combo_ref, rec?.target_defaulted], ['proposed', 'system_recommended', 'execute', CLAUDE.comboRef, true])
  assert.deepEqual([rec?.recommendation?.source, rec?.recommendation?.rule], ['system', 'system_edge'])
  assert.match(rec?.instruction ?? '', /按命令清单执行；不改写命令，失败时用 handoff 的 evidence\.failure_class 给出分类与依据/u)
  assert.deepEqual([rec?.behavior_combo_instance_id, rec?.behavior_node_id, rec?.track, rec?.behavior_bound_instance_id], ['bci:dsp_v0', 'execute', 'test', 'bci:dsp_dev'])
})

test('检视组合不在白名单：取目录里第一个白名单内的可用组合；都没有 → 不落推荐、派生 verify_needs_user', async () => {
  // T038 起四个执行器都在白名单内：检视组合用一个假想的白名单外执行器；目录里第一个白名单内的可用组合是 Codex。
  const OTHER = 'other-cli/cli-login/m/medium'
  const { h, review } = await scenario(OTHER)
  await h.landing!.land(review)
  assert.equal(children(h)[0]?.combo_snapshot.combo_ref, CODEX.comboRef)
  // 目录里没有任何可用组合（都离线）：不落推荐。
  const none = await scenario(OTHER, DEFAULT_FACTS.map(f => ({ ...f, available: false })))
  await none.h.landing!.land(none.review)
  assert.deepEqual(children(none.h), [])
  const items = new ProjectionService({ store: none.h.f.store, readSessionEvents: async () => [] }).attention(none.h.room.room_id)
  assert.ok(items.some(i => i.code === 'verify_needs_user' && i.ref.id === 'dsp_rev'), JSON.stringify(items.map(i => [i.code, i.ref.id])))
})

test('开发组合的检视通过：pass → end，不落推荐', async () => {
  const { h, review } = await scenario(CLAUDE.comboRef)
  const dev: Dispatch = { ...review, behavior_combo_instance_id: 'bci:dsp_rev', behavior_node_id: 'verify', behavior_combo_def_version: BEHAVIOR_COMBO.develop.version, track: undefined, behavior_bound_instance_id: undefined } as Dispatch
  await h.f.store.put('dispatches', dev)
  await h.landing!.land(dev)
  assert.deepEqual(children(h), [])
})
