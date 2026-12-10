/**
 * F016-CODE-008 — 系统出边推荐落下时已带好归属（实例 / 节点 / 版本 / 轨道 / 绑定实例，F016 design §3）；确认时**改了行为**，
 * 这五个组合字段必须整组换成新归属，不得从推荐记录残留：
 * - 执行推荐改成「实现」→ 按直接派工规则归属（新开开发实例），不带测试轨与绑定 id（否则交付误报 track_violation、绑定 id 泄进开发实例）；
 * - 实现推荐改成「执行」→ 没有可归入的实例，派工不属任何实例（不留在旧验证节点、mode 却不同）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { BEHAVIOR_COMBO, executionIdOf } from '@qiaozhi/orkest-core-domain'
import type { ComboAssignment, Dispatch, ExecutionRef, WorkMode } from '@qiaozhi/orkest-core-domain'

import { CODEX, dispatchHarness } from './support/dispatch-harness.ts'

const COMBO_FIELDS = ['behavior_combo_instance_id', 'behavior_node_id', 'behavior_combo_def_version', 'track', 'behavior_bound_instance_id'] as const

async function scenario(recMode: WorkMode, node: 'execute' | 'impl') {
  const h = await dispatchHarness()
  const ids = await h.dispatched()
  const real = h.f.store.get('dispatches', ids.dispatchId)!
  const base = { ...real, state: 'settled' as const, settled_at: real.created_at, origin: 'user' as const }
  const put = async (id: string, over: Partial<Dispatch>) => {
    await h.f.store.put('dispatches', { ...base, dispatch_id: id, idempotency_key: id, ...over })
    const e: ExecutionRef = { execution_id: executionIdOf(id), dispatch_id: id, sequence: 1, executor_id: 'codex', runtime_id: 'local', executor_session_id: `ses-${id}`, observed_state: 'completed', cold_start: true, last_observed_at: real.created_at }
    await h.f.store.put('executions', e)
  }
  // 夹具派工本身已结算出去（它占着成员会让确认报 member_in_flight）。
  await h.f.store.put('dispatches', { ...real, state: 'settled', settled_at: real.created_at })
  const inV = { behavior_combo_instance_id: 'bci:dsp_v0', behavior_combo_def_version: BEHAVIOR_COMBO.verify.version, track: 'test' as const, behavior_bound_instance_id: 'bci:dsp_dev' }
  await put('dsp_dev', { mode: 'implement', behavior_combo_instance_id: 'bci:dsp_dev', behavior_node_id: 'implement', behavior_combo_def_version: BEHAVIOR_COMBO.develop.version, track: undefined })
  await put('dsp_v2', { mode: 'verify', behavior_node_id: 'review', ...inV })
  const preset: ComboAssignment = { ...inV, behavior_node_id: node }
  const rec = await h.dispatch.propose({
    roomId: h.room.room_id, origin: 'system_recommended', sourceId: `sys:${node}`, parentDispatchId: 'dsp_v2', comboRef: CODEX.comboRef, mode: recMode,
    instruction: '按命令清单执行', recommendation: { source: 'system', action: 'next_member', rule: 'system_edge', reason: 'r' }, behaviorCombo: preset,
  }) as Dispatch
  assert.equal(rec.track, 'test', '推荐落下时带测试轨')
  return { h, rec }
}

const comboOf = (d: Dispatch) => Object.fromEntries(COMBO_FIELDS.flatMap(k => (d[k] === undefined ? [] : [[k, d[k]]])))

test('执行推荐改成「实现」确认：归入新开的开发实例，不残留测试轨与绑定 id；确认 intent 与落盘一致', async () => {
  const { h, rec } = await scenario('execute', 'execute')
  try {
    const r = await h.dispatch.startProposed(rec.dispatch_id, { idempotencyKey: 'c-1', overrides: { mode: 'implement' } })
    assert.ok(!('ok' in r), JSON.stringify(r))
    assert.deepEqual(comboOf(r), {
      behavior_combo_instance_id: `bci:${rec.dispatch_id}`, behavior_node_id: 'implement', behavior_combo_def_version: BEHAVIOR_COMBO.develop.version,
    })
    const op = h.f.store.list('operations').find(o => o.dispatch_id === rec.dispatch_id && o.kind === 'dispatch_start')
    assert.deepEqual((op?.intent as { confirm?: { behavior_combo?: ComboAssignment } } | undefined)?.confirm?.behavior_combo, comboOf(r), '先入 intent 的归属即落盘的归属')
    await h.elapse()
    const d = h.f.store.get('dispatches', rec.dispatch_id)!
    assert.notEqual(d.failure_code, 'track_violation')
    assert.equal(d.state, 'submitted', d.failure_code)
  } finally { await h.f.close() }
})

test('实现推荐改成「执行」确认：没有可归入的实例 → 不属任何实例，不留在旧验证节点', async () => {
  const { h, rec } = await scenario('implement', 'impl')
  try {
    const r = await h.dispatch.startProposed(rec.dispatch_id, { idempotencyKey: 'c-1', overrides: { mode: 'execute' } })
    assert.ok(!('ok' in r), JSON.stringify(r))
    assert.equal(r.mode, 'execute')
    assert.deepEqual(comboOf(r), {})
  } finally { await h.f.close() }
})

test('行为未改：沿用推荐上定好的归属（含轨道与绑定 id）', async () => {
  const { h, rec } = await scenario('implement', 'impl')
  try {
    const r = await h.dispatch.startProposed(rec.dispatch_id, { idempotencyKey: 'c-1' })
    assert.ok(!('ok' in r), JSON.stringify(r))
    assert.deepEqual(comboOf(r), comboOf(rec))
  } finally { await h.f.close() }
})
