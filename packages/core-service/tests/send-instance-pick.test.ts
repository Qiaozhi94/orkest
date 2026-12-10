/**
 * F016 T042（`IR-008`）——send 的实例归属：须选而未选 → `combo_instance_mismatch`（不写任何记录）；选了 → 按所选归属；选了非候选 → 拒绝。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { BEHAVIOR_COMBO, executionIdOf } from '@qiaozhi/orkest-core-domain'
import type { Dispatch } from '@qiaozhi/orkest-core-domain'

import { CLAUDE, CODEX, dispatchHarness } from './support/dispatch-harness.ts'

/** 任务里放一个等「验证实现」的验证实例（设计已结算）。 */
async function withVerifyInstance() {
  const h = await dispatchHarness()
  const ids = await h.dispatched()
  const real = h.f.store.get('dispatches', ids.dispatchId)!
  const { source_message_id: _s, ...base } = real
  const design: Dispatch = {
    ...base, dispatch_id: 'dsp_design', idempotency_key: 'dsp_design', state: 'settled', settled_at: new Date(Date.parse(real.created_at) + 1000).toISOString(), origin: 'capability_recommended',
    mode: 'implement', behavior_combo_instance_id: 'bci:dsp_design', behavior_node_id: 'design', behavior_combo_def_version: BEHAVIOR_COMBO.verify.version, track: 'test',
  }
  await h.f.store.put('dispatches', design)
  await h.f.store.put('executions', { execution_id: executionIdOf('dsp_design'), dispatch_id: 'dsp_design', sequence: 1, executor_id: 'codex', runtime_id: 'local', executor_session_id: 'ses-d', observed_state: 'completed', cold_start: false, last_observed_at: real.created_at })
  // 夹具里那条派工结算掉（它的开发实例此后等检视，不是「实现」的候选）。
  await h.f.store.put('dispatches', { ...real, state: 'settled', settled_at: real.created_at })
  return h
}

test('候选里有验证实例：未选 → combo_instance_mismatch 且不写记录；选「新开」→ 开发实例；选验证实例 → 测试轨', async () => {
  const h = await withVerifyInstance()
  const before = h.f.store.list('dispatches').length
  const send = (clientMessageId: string, comboInstanceId?: string) => h.dispatch.send({
    roomId: h.room.room_id, clientMessageId, body: '@codex 实现', mentions: [{ comboRef: CODEX.comboRef }], mode: 'implement', ...(comboInstanceId === undefined ? {} : { comboInstanceId }),
  })
  const r = await send('m-2')
  assert.ok('ok' in r && r.ok === false && r.code === 'combo_instance_mismatch', JSON.stringify(r))
  assert.equal(h.f.store.list('dispatches').length, before)
  // 先试非候选：成功的那次之后成员在飞，再发就走引导分流、到不了归属判定。
  const bad = await send('m-4', 'bci:nope')
  assert.ok('ok' in bad && bad.ok === false && bad.code === 'combo_instance_mismatch')
  const fresh = await send('m-3', 'new')
  assert.ok(!('ok' in fresh && fresh.ok === false), JSON.stringify(fresh))
  const created = h.f.store.list('dispatches').find(d => d.source_message_id !== undefined && d.dispatch_id !== h.f.store.list('dispatches')[0]?.dispatch_id && d.behavior_combo_def_version === BEHAVIOR_COMBO.develop.version && d.state !== 'settled')
  assert.equal(created?.track, undefined, '新开：开发实例，不是测试轨')
})

/**
 * F016-CODE-052（e2e `restart-takeover-multi` / `startup-gate-open-page` 暴露）：同一条消息 @ 两位成员各开了一个「开发」实例、
 * 两个都在等检视；再同时 @ 两位派「检视」——检视节点不限作者，两个目标的候选都是这两个实例 → 须选（不按最近活动推断，#36）；
 * 选了其一 → 两个派工都归入它的检视节点。
 */
test('同时 @ 两位、两个开发实例都等检视：未选 → combo_instance_mismatch 且不写记录；选其一 → 两个派工都归入它', async () => {
  const h = await dispatchHarness()
  const first = await h.send('m-1', '@codex @claude 先读一下', [CODEX.comboRef, CLAUDE.comboRef])
  assert.ok(first.ok, JSON.stringify(first))
  await h.elapse()
  const impl = h.f.store.list('dispatches')
  assert.equal(impl.length, 2)
  const instances = [...new Set(impl.map(d => d.behavior_combo_instance_id))]
  assert.equal(instances.length, 2, `前提：两个派工各开一个开发实例（${instances.join(', ')}）`)
  for (const d of impl) await h.f.store.put('dispatches', { ...d, state: 'settled', settled_at: d.created_at })

  const send = (clientMessageId: string, comboInstanceId?: string) => h.dispatch.send({
    roomId: h.room.room_id, clientMessageId, body: '@codex @claude 接着做', mentions: [{ comboRef: CODEX.comboRef }, { comboRef: CLAUDE.comboRef }], mode: 'verify',
    ...(comboInstanceId === undefined ? {} : { comboInstanceId }),
  })
  const unpicked = await send('m-2')
  assert.ok('ok' in unpicked && unpicked.ok === false && unpicked.code === 'combo_instance_mismatch', JSON.stringify(unpicked))
  assert.equal(h.f.store.list('dispatches').length, 2, '须选而未选：不写任何派工')

  const chosen = instances[0]!
  const picked = await send('m-3', chosen)
  assert.ok(picked.ok, JSON.stringify(picked))
  const reviews = h.f.store.list('dispatches').filter(d => !impl.some(x => x.dispatch_id === d.dispatch_id))
  assert.equal(reviews.length, 2)
  assert.deepEqual(reviews.map(d => [d.behavior_combo_instance_id, d.behavior_node_id]), [[chosen, 'verify'], [chosen, 'verify']], '两个目标都归入所选实例的检视节点')
})
