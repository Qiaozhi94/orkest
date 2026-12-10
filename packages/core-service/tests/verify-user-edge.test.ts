/**
 * F016-CODE-020（design §5 推进机制 1：「插件卸载后实例停在执行节点，用户可直接派工继续」）——执行结果交给用户（或结果未定）之后，
 * 用户在输入框选「执行」并显式归入该验证实例即可再执行一次：派工落在执行节点、冷启动、照样装配命令清单；不选归入 → 须选（不自动归入）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { BEHAVIOR_COMBO, executionIdOf, handoffSuggestionIdOf } from '@qiaozhi/orkest-core-domain'
import type { Dispatch, EdgeOutcome } from '@qiaozhi/orkest-core-domain'

import { ProjectionService } from '../src/logic.ts'
import { CLAUDE, DEFAULT_FACTS, dispatchHarness } from './support/dispatch-harness.ts'

type H = Awaited<ReturnType<typeof dispatchHarness>>
const VER = BEHAVIOR_COMBO.verify.version
const later = (iso: string, s: number) => new Date(Date.parse(iso) + s * 1000).toISOString()

async function settledAt(h: H, base: Dispatch, id: string, node: string, mode: Dispatch['mode'], s: number, over: Partial<Dispatch> = {}, suggestion?: Record<string, unknown>) {
  const { source_message_id: _src, ...rest } = base
  const d: Dispatch = {
    ...rest, dispatch_id: id, idempotency_key: id, state: 'settled', settled_at: later(base.created_at, s), submitted_at: later(base.created_at, s - 1), mode,
    behavior_combo_instance_id: 'bci:dsp_design', behavior_node_id: node, behavior_combo_def_version: VER, track: 'test', ...over,
  }
  await h.f.store.put('dispatches', d)
  const exe = executionIdOf(id)
  await h.f.store.put('executions', { execution_id: exe, dispatch_id: id, sequence: 1, executor_id: 'codex', runtime_id: 'local', executor_session_id: `ses-${id}`, observed_state: 'completed', cold_start: true, last_observed_at: d.settled_at as string, host_tools_available: ['handoff'] })
  h.executors.writeTurn(`ses-${id}`, exe, 'completed', `${id} 的回答`)
  if (suggestion !== undefined) {
    await h.f.store.put('handoff_suggestions', {
      id: handoffSuggestionIdOf(exe, 1), dispatch_id: id, execution_id: exe, call_seq: 1, args: suggestion, verdict: 'accepted', reasons: [], observed_via: 'callback', created_at: d.settled_at as string,
      ...(suggestion.evidence === undefined ? {} : { evidence: { accepted: suggestion.evidence as never, rejected: [] } }),
    })
  }
}

async function afterExecute(outcome: EdgeOutcome | undefined) {
  const h = await dispatchHarness({ f005: { facts: () => DEFAULT_FACTS } })
  const ids = await h.dispatched()
  const real = h.f.store.get('dispatches', ids.dispatchId)!
  await h.f.store.put('dispatches', { ...real, state: 'settled', settled_at: real.created_at })
  await settledAt(h, real, 'dsp_design', 'design', 'implement', 10, {}, { action: 'next_member', mode: 'implement', reason: 'r', evidence: { commands: [{ command: 'npm test' }] } })
  await settledAt(h, real, 'dsp_impl', 'impl', 'implement', 20, {}, { action: 'next_member', mode: 'verify', reason: 'r' })
  await settledAt(h, real, 'dsp_review', 'review', 'verify', 30, {}, { action: 'done', reason: '通过' })
  await settledAt(h, real, 'dsp_exec', 'execute', 'execute', 40, outcome === undefined ? {} : { node_outcome: { outcome, source: 'evidence_check', check_ref: 'check:x', recorded_at: later(real.created_at, 41) } }, { action: 'done', reason: 'r' })
  return h
}

const sendExecute = (h: H, id: string, pick: boolean) => h.dispatch.send({
  roomId: h.room.room_id, clientMessageId: id, body: '环境修好了，再执行一次', mentions: [{ comboRef: CLAUDE.comboRef }], mode: 'execute', ...(pick ? { comboInstanceId: 'bci:dsp_design' } : {}),
})

test('env_error / 结果未定之后：显式归入验证实例再派「执行」→ 落在执行节点并交付（命令清单照样装配）', async () => {
  for (const outcome of ['env_error', undefined] as const) {
    const h = await afterExecute(outcome)
    try {
      const view = new ProjectionService({ store: h.f.store, readSessionEvents: async () => [] }).comboInstances(h.room.room_id).find(i => i.id === 'bci:dsp_design')
      assert.deepEqual([view?.ended, view?.nextNodeId, view?.nextBehavior], [false, 'execute', 'execute'], String(outcome))
      const unpicked = await sendExecute(h, `m-np-${String(outcome)}`, false)
      assert.ok(!unpicked.ok && unpicked.code === 'combo_instance_mismatch', '不自动归入')
      const r = await sendExecute(h, `m-p-${String(outcome)}`, true)
      assert.ok(r.ok, JSON.stringify(r))
      await h.elapse()
      const d = h.f.store.get('dispatches', r.dispatches[0]!.dispatch_id)!
      assert.deepEqual([d.behavior_combo_instance_id, d.behavior_node_id, d.track], ['bci:dsp_design', 'execute', 'test'], String(outcome))
      assert.equal(d.state, 'submitted', d.failure_code)
      assert.ok(d.context_refs?.some(x => x.kind === 'command_plan'))
    } finally { await h.f.close() }
  }
})
