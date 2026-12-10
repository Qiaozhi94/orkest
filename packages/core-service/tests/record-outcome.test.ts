/**
 * F016 T016（`FR-009`, `FR-010`, `IR-003`, `AC-012`；design §4「能力推荐、补附推荐与结果记录」`recordOutcome`、§5 推进机制 1）。
 *
 * 执行节点的具名结果只经 Core 的 `recordOutcome` 写到派工上（`node_outcome`，先写后落推荐），按「验证」组合出边：
 * - `test_error` → 回到本实例「验证实现」的原作者；`impl_error` → 绑定开发实例「实现」节点的原作者（没有绑定 → 不落推荐，交给用户）；
 * - `pass` / `env_error` / `design_defect` / `evidence_incomplete` → 不落推荐（结束 / 交给用户，由派生提醒呈现）；
 * - 推荐来源 `system_recommended`（source system、rule system_edge），归属在落推荐时就算好写进 proposed 记录（两条出边行为相同，
 *   确认时按行为猜不出走的是哪条）；只接受当前节点的合法结果；幂等（已有结果不改写、不重复落推荐）；启动补发能补上「有结果没推荐」。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { BEHAVIOR_COMBO, executionIdOf } from '@qiaozhi/orkest-core-domain'
import type { Dispatch, ExecutionRef } from '@qiaozhi/orkest-core-domain'

import { ProjectionService } from '../src/logic.ts'
import { dispatchHarness } from './support/dispatch-harness.ts'

type Harness = Awaited<ReturnType<typeof dispatchHarness>>

async function scenario(opts: { bound?: boolean } = {}) {
  const h = await dispatchHarness()
  const ids = await h.dispatched()
  const real = h.f.store.get('dispatches', ids.dispatchId)!
  const base = { ...real, state: 'settled' as const, settled_at: real.created_at, origin: 'user' as const }
  const put = async (id: string, over: Partial<Dispatch>) => {
    const d: Dispatch = { ...base, dispatch_id: id, idempotency_key: id, ...over }
    await h.f.store.put('dispatches', d)
    const e: ExecutionRef = { execution_id: executionIdOf(id), dispatch_id: id, sequence: 1, executor_id: 'codex', runtime_id: 'local', executor_session_id: `ses-${id}`, observed_state: 'completed', cold_start: true, last_observed_at: real.created_at }
    await h.f.store.put('executions', e)
    return d
  }
  const dev = BEHAVIOR_COMBO.develop.version
  const ver = BEHAVIOR_COMBO.verify.version
  await put('dsp_dev', { mode: 'implement', behavior_combo_instance_id: 'bci:dsp_dev', behavior_node_id: 'implement', behavior_combo_def_version: dev, target_participant_id: real.target_participant_id })
  const inV = { behavior_combo_instance_id: 'bci:dsp_v0', behavior_combo_def_version: ver, track: 'test' as const, ...(opts.bound === false ? {} : { behavior_bound_instance_id: 'bci:dsp_dev' }) }
  await put('dsp_v1', { mode: 'implement', behavior_node_id: 'impl', ...inV })
  const exe = await put('dsp_v3', { mode: 'execute', behavior_node_id: 'execute', ...inV })
  return { h, real, exe }
}

const proposedChildren = (h: Harness, parent: string) => h.f.store.list('dispatches').filter(d => d.parent_dispatch_id === parent && d.state === 'proposed')

test('test_error：先写 node_outcome，再落回到「验证实现」原作者的系统推荐（归属在推荐上算好）', async () => {
  const { h, real } = await scenario()
  const r = await h.dispatch.capability.recordOutcome({ executionId: executionIdOf('dsp_v3'), outcome: 'test_error', checkRef: 'check:exe-v3' })
  assert.ok(!('ok' in r && r.ok === false), JSON.stringify(r))
  const d = h.f.store.get('dispatches', 'dsp_v3')!
  assert.deepEqual([d.node_outcome?.outcome, d.node_outcome?.source, d.node_outcome?.check_ref], ['test_error', 'evidence_check', 'check:exe-v3'])
  const [rec] = proposedChildren(h, 'dsp_v3')
  assert.equal(rec?.origin, 'system_recommended')
  assert.deepEqual([rec?.recommendation?.source, rec?.recommendation?.rule, rec?.mode], ['system', 'system_edge', 'implement'])
  assert.equal(rec?.target_participant_id, real.target_participant_id, '验证实现的原作者')
  assert.deepEqual([rec?.behavior_combo_instance_id, rec?.behavior_node_id, rec?.track], ['bci:dsp_v0', 'impl', 'test'])
})

test('impl_error：推荐落在绑定开发实例的「实现」节点、目标是其原作者；没有绑定 → 不落推荐', async () => {
  const { h, real } = await scenario()
  await h.dispatch.capability.recordOutcome({ executionId: executionIdOf('dsp_v3'), outcome: 'impl_error', checkRef: 'check:x' })
  const [rec] = proposedChildren(h, 'dsp_v3')
  assert.deepEqual([rec?.behavior_combo_instance_id, rec?.behavior_node_id, rec?.behavior_combo_def_version], ['bci:dsp_dev', 'implement', BEHAVIOR_COMBO.develop.version])
  assert.equal(rec?.track, undefined, '开发实例的节点不带轨道')
  assert.equal(rec?.target_participant_id, real.target_participant_id)
  const unbound = await scenario({ bound: false })
  await unbound.h.dispatch.capability.recordOutcome({ executionId: executionIdOf('dsp_v3'), outcome: 'impl_error', checkRef: 'check:x' })
  assert.equal(unbound.h.f.store.get('dispatches', 'dsp_v3')?.node_outcome?.outcome, 'impl_error')
  assert.deepEqual(proposedChildren(unbound.h, 'dsp_v3'), [], '没有绑定实例：交给用户')
})

test('pass / 交给用户的结果：只写 node_outcome，不落推荐', async () => {
  for (const outcome of ['pass', 'env_error', 'design_defect', 'evidence_incomplete'] as const) {
    const { h } = await scenario()
    await h.dispatch.capability.recordOutcome({ executionId: executionIdOf('dsp_v3'), outcome, checkRef: 'check:x' })
    assert.equal(h.f.store.get('dispatches', 'dsp_v3')?.node_outcome?.outcome, outcome)
    assert.deepEqual(proposedChildren(h, 'dsp_v3'), [], outcome)
  }
})

test('幂等：已有结果不改写、不重复落推荐；不合法的结果与非执行派工被拒', async () => {
  const { h } = await scenario()
  await h.dispatch.capability.recordOutcome({ executionId: executionIdOf('dsp_v3'), outcome: 'test_error', checkRef: 'check:a' })
  const first = h.f.store.get('dispatches', 'dsp_v3')!.node_outcome
  await h.dispatch.capability.recordOutcome({ executionId: executionIdOf('dsp_v3'), outcome: 'pass', checkRef: 'check:b' })
  assert.deepEqual(h.f.store.get('dispatches', 'dsp_v3')!.node_outcome, first, '已有结果不改写')
  assert.equal(proposedChildren(h, 'dsp_v3').length, 1)
  const bad = await h.dispatch.capability.recordOutcome({ executionId: executionIdOf('dsp_v3'), outcome: 'fail', checkRef: 'check:c' })
  assert.ok('ok' in bad && bad.ok === false)
  const notExec = await h.dispatch.capability.recordOutcome({ executionId: executionIdOf('dsp_v1'), outcome: 'pass', checkRef: 'check:d' })
  assert.ok('ok' in notExec && notExec.ok === false && notExec.code === 'invalid_input')
  const unknown = await h.dispatch.capability.recordOutcome({ executionId: 'exe_nope', outcome: 'pass', checkRef: 'check:e' })
  assert.ok('ok' in unknown && unknown.ok === false && unknown.code === 'execution_unknown')
})

test('启动补发：有 node_outcome 而推荐没落（崩在两步之间）→ 补落一次，不重复', async () => {
  const { h } = await scenario()
  const d = h.f.store.get('dispatches', 'dsp_v3')!
  await h.f.store.put('dispatches', { ...d, node_outcome: { outcome: 'test_error', source: 'evidence_check', check_ref: 'check:x', recorded_at: d.created_at } })
  await h.dispatch.capability.replayOutcomeRecommendations()
  await h.dispatch.capability.replayOutcomeRecommendations()
  assert.equal(proposedChildren(h, 'dsp_v3').length, 1)
})

test('F016-CODE-047：实例视图暴露回到原作者时原作者的参与者 id、以及他是否该组合的默认成员（UI 按参与者判归属候选）', async () => {
  const { h, real } = await scenario()
  await h.dispatch.capability.recordOutcome({ executionId: executionIdOf('dsp_v3'), outcome: 'test_error', checkRef: 'check:x' })
  // 测试错 → 回到「验证实现」原作者；确认推荐之前实例停在执行节点。让推荐被拒，实例照常派生下一节点（带原作者）。
  const [rec] = proposedChildren(h, 'dsp_v3')
  await h.dispatch.closeRecommendation(rec!.dispatch_id, 'reject')
  const view = new ProjectionService({ store: h.f.store, readSessionEvents: async () => [] }).comboInstances(h.room.room_id).find(i => i.id === 'bci:dsp_v0')
  assert.deepEqual([view?.nextNodeId, view?.nextAuthorParticipantId, view?.nextAuthorDefault], ['impl', real.target_participant_id, true])
})

test('F016-CODE-043：空引用 → invalid_input；派工未结算、执行不是最新一次、节点已不是实例当前节点 → 拒绝且不写结果', async () => {
  const rejected = (r: unknown, code: string, rule?: string) => {
    assert.ok(typeof r === 'object' && r !== null && 'ok' in r && r.ok === false, JSON.stringify(r))
    const x = r as unknown as { code: string; rule?: string }
    assert.deepEqual([x.code, x.rule], [code, rule])
  }
  const record = (h: Harness, executionId = executionIdOf('dsp_v3'), checkRef = 'check:x') => h.dispatch.capability.recordOutcome({ executionId, outcome: 'test_error', checkRef })
  const untouched = (h: Harness) => { assert.equal(h.f.store.get('dispatches', 'dsp_v3')?.node_outcome, undefined); assert.deepEqual(proposedChildren(h, 'dsp_v3'), []) }

  const empty = await scenario()
  rejected(await record(empty.h, executionIdOf('dsp_v3'), ' '), 'invalid_input')
  untouched(empty.h)
  rejected(await empty.h.dispatch.capability.reportAcceptance({ capabilityId: 'evidence', taskId: empty.h.task.task_id, verdict: 'accepted', coveredDispatchIds: [], sourceAcceptanceId: '' }), 'invalid_input')
  assert.deepEqual(empty.h.f.store.list('acceptance_reports'), [])

  const running = await scenario()
  const d3 = running.h.f.store.get('dispatches', 'dsp_v3')!
  await running.h.f.store.put('dispatches', { ...d3, state: 'submitted', settled_at: undefined })
  rejected(await record(running.h), 'precondition_changed', 'dispatch_not_settled')
  untouched(running.h)

  const retried = await scenario()
  const e1 = retried.h.f.store.get('executions', executionIdOf('dsp_v3'))!
  await retried.h.f.store.put('executions', { ...e1, execution_id: 'exe_v3_2', sequence: 2, executor_session_id: 'ses-v3-2' })
  rejected(await record(retried.h), 'precondition_changed', 'execution_superseded')
  untouched(retried.h)

  const moved = await scenario()
  const later = new Date(Date.parse(d3.created_at) + 60_000).toISOString()
  await moved.h.f.store.put('dispatches', { ...moved.h.f.store.get('dispatches', 'dsp_v3')!, dispatch_id: 'dsp_v4', idempotency_key: 'dsp_v4', created_at: later, settled_at: later })
  rejected(await record(moved.h), 'precondition_changed', 'node_not_current')
  untouched(moved.h)
})

test('F016-CODE-010：impl_error / test_error 的推荐把核对结论、成员的失败分类与命令清单写进成员看得到的指令（不叫成员去看验收视图）', async () => {
  for (const outcome of ['impl_error', 'test_error'] as const) {
    const { h } = await scenario()
    const at = h.f.store.get('dispatches', 'dsp_v3')!.created_at
    await h.f.store.put('handoff_suggestions', {
      id: 'hs-plan', dispatch_id: 'dsp_v1', execution_id: executionIdOf('dsp_v1'), call_seq: 1, args: { action: 'next_member', mode: 'verify', reason: 'r' }, verdict: 'accepted', reasons: [],
      observed_via: 'callback', created_at: at, evidence: { accepted: { commands: [{ command: 'pnpm test auth', purpose: '鉴权用例' }] }, rejected: [] },
    })
    const d3 = h.f.store.get('dispatches', 'dsp_v3')!
    await h.f.store.put('dispatches', { ...d3, context_refs: [{ kind: 'command_plan', id: 'hs-plan', role: 'command_plan', delivery: 'rendered' }] })
    await h.f.store.put('handoff_suggestions', {
      id: 'hs-exe', dispatch_id: 'dsp_v3', execution_id: executionIdOf('dsp_v3'), call_seq: 1, args: { action: 'done', reason: 'r' }, verdict: 'accepted', reasons: [],
      observed_via: 'callback', created_at: at, evidence: { accepted: { failure_class: { class: outcome, reason: 'auth.ts 没处理空 token，用例 3 失败' } }, rejected: [] },
    })
    await h.dispatch.capability.recordOutcome({ executionId: executionIdOf('dsp_v3'), outcome, checkRef: `check:${executionIdOf('dsp_v3')}` })
    const [rec] = proposedChildren(h, 'dsp_v3')
    assert.ok(rec !== undefined, outcome)
    assert.doesNotMatch(rec.instruction, /验收视图/u, outcome)
    assert.match(rec.instruction, /命令核对：未通过/u, outcome)
    assert.match(rec.instruction, /auth\.ts 没处理空 token，用例 3 失败/u, outcome)
    assert.match(rec.instruction, /1\. pnpm test auth（鉴权用例）/u, outcome)
  }
})
