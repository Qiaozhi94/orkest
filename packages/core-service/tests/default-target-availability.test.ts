/**
 * F016-CODE-021 回归（design §4「推荐的缺省目标」）：缺省目标只取组合事实里在场且不是确定性离线的组合——与 `facts.delivery()`
 * （剔除 `unavailable`、保留 `available` / `unknown`）同一口径。事实里缺席的组合（执行器离线时 delivery 把它剔掉了）不得当可用：
 * 否则选中离线组合、标 `target_defaulted`，确认时才 `combo_unavailable`。能力推荐与系统出边落推荐两处同口径。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { BEHAVIOR_COMBO, executionIdOf, handoffSuggestionIdOf } from '@qiaozhi/orkest-core-domain'
import type { Dispatch } from '@qiaozhi/orkest-core-domain'

import type { ComboFact } from '../src/logic.ts'
import { CLAUDE, CODEX, DEFAULT_FACTS, dispatchHarness } from './support/dispatch-harness.ts'

const codexOnly: readonly ComboFact[] = DEFAULT_FACTS.filter(c => c.comboRef === CODEX.comboRef)

test('能力推荐：对象派工的组合已不在事实里（执行器离线）→ 跳过它，取下一个可用组合', async () => {
  let facts: readonly ComboFact[] = DEFAULT_FACTS
  const h = await dispatchHarness({ f005: { facts: () => facts } })
  try {
    const subject = await h.dispatched('m-1', '@claude 实现', [CLAUDE.comboRef])
    facts = codexOnly
    const r = await h.dispatch.capability.proposeForCapability({ capabilityId: 'evidence', requestId: 'r-1', roomId: h.room.room_id, behavior: 'implement', instruction: 'i', subjectDispatchId: subject.dispatchId })
    assert.ok(!('ok' in r), JSON.stringify(r))
    assert.deepEqual([r.combo_snapshot.combo_ref, r.target_defaulted], [CODEX.comboRef, true])
  } finally { await h.f.close() }
})

test('能力推荐：对象派工的组合状态未知（unknown，未确定离线）→ 照常沿用（与 delivery 口径一致，未知不据以拒绝）', async () => {
  let facts: readonly ComboFact[] = DEFAULT_FACTS
  const h = await dispatchHarness({ f005: { facts: () => facts } })
  try {
    const subject = await h.dispatched('m-1', '@claude 实现', [CLAUDE.comboRef])
    facts = DEFAULT_FACTS.map(c => (c.comboRef === CLAUDE.comboRef ? { ...c, available: false, availability: 'unknown' as const, reason: '探测超时' } : c))
    const r = await h.dispatch.capability.proposeForCapability({ capabilityId: 'evidence', requestId: 'r-2', roomId: h.room.room_id, behavior: 'implement', instruction: 'i', subjectDispatchId: subject.dispatchId })
    assert.ok(!('ok' in r), JSON.stringify(r))
    assert.equal(r.combo_snapshot.combo_ref, CLAUDE.comboRef)
  } finally { await h.f.close() }
})

test('系统出边：检视组合已不在事实里（执行器离线）→ 不沿用，取目录里第一个白名单内的可用组合', async () => {
  const h = await dispatchHarness({ f005: { facts: () => codexOnly } })
  try {
    const ids = await h.dispatched()
    const real = h.f.store.get('dispatches', ids.dispatchId)!
    const { source_message_id: _source, ...base } = real
    const review: Dispatch = {
      ...base, dispatch_id: 'dsp_rev', idempotency_key: 'dsp_rev', state: 'settled', settled_at: new Date(Date.parse(real.submitted_at ?? real.created_at) + 1000).toISOString(),
      origin: 'user', mode: 'verify', combo_snapshot: { ...real.combo_snapshot, combo_ref: CLAUDE.comboRef },
      behavior_combo_instance_id: 'bci:dsp_v0', behavior_node_id: 'review', behavior_combo_def_version: BEHAVIOR_COMBO.verify.version, track: 'test', behavior_bound_instance_id: 'bci:dsp_dev',
    }
    await h.f.store.put('dispatches', review)
    const exe = executionIdOf('dsp_rev')
    await h.f.store.put('executions', { execution_id: exe, dispatch_id: 'dsp_rev', sequence: 1, executor_id: 'claude-code', runtime_id: 'local', executor_session_id: 'ses-rev', observed_state: 'completed', cold_start: true, last_observed_at: real.created_at, host_tools_available: ['handoff'] })
    await h.f.store.put('handoff_suggestions', { id: handoffSuggestionIdOf(exe, 1), dispatch_id: 'dsp_rev', execution_id: exe, call_seq: 1, args: { action: 'done', reason: '通过' }, verdict: 'accepted', reasons: [], observed_via: 'callback', created_at: real.created_at })
    await h.landing!.land(review)
    const rec = h.f.store.list('dispatches').find(d => d.parent_dispatch_id === 'dsp_rev')
    assert.deepEqual([rec?.mode, rec?.combo_snapshot.combo_ref, rec?.target_defaulted], ['execute', CODEX.comboRef, true])
  } finally { await h.f.close() }
})
