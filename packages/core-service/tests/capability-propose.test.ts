/**
 * F016 T010（`IR-003`, `FR-007`, `FR-012`, `DR-003`, `AC-007`, `AC-014`；design §4「能力推荐」与「推荐的缺省目标」、§3「推荐的来源」）。
 *
 * - 落 `proposed` 派工：来源 `capability_recommended`（source capability、rule capability_request）；指令存为推荐的指令（草稿可编辑），
 *   Finding 摘要存派工字段 `finding_brief`，不进指令正文；id 由 (能力, requestId) 确定性派生，重复调用返回同一条（#8）。
 * - 没给目标：按缺省目标顺序取——对象派工的组合 → 任务内最近一次「实现」的组合 → 目录里第一个可用组合，记 `target_defaulted`；
 *   都取不到 → `no_available_target`，不建派工（不引入「无目标的 proposed 派工」，DOC-026）。
 * - `startCombo: verify`：作为新「验证」实例的首派，归属预置（design 节点、测试轨、绑定同任务最近未结束的开发实例）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { BEHAVIOR_COMBO } from '@qiaozhi/orkest-core-domain'

import { CLAUDE, CODEX, DEFAULT_FACTS, dispatchHarness } from './support/dispatch-harness.ts'

const brief = { ids: ['fnd_1', 'fnd_2'], text: 'fnd_1 [major] src/a.ts:3-5 并发问题\nfnd_2 [minor] src/a.ts 命名' }

test('落推荐：来源 capability、指令与 finding_brief 分存、确定性 id', async () => {
  const h = await dispatchHarness({ f005: { facts: () => DEFAULT_FACTS } })
  const input = { capabilityId: 'evidence', requestId: 'req-1', roomId: h.room.room_id, comboRef: CLAUDE.comboRef, behavior: 'implement' as const, instruction: '按下列 Finding 返工', findingBrief: brief }
  const d = await h.dispatch.capability.proposeForCapability(input)
  assert.ok(!('ok' in d), JSON.stringify(d))
  assert.deepEqual([d.state, d.origin, d.recommendation?.source, d.recommendation?.rule, d.mode], ['proposed', 'capability_recommended', 'capability', 'capability_request', 'implement'])
  assert.equal(d.instruction, '按下列 Finding 返工', '指令只放可编辑的那一句')
  assert.deepEqual(d.finding_brief, brief, 'Finding 摘要单存，不进指令正文')
  assert.equal(d.target_defaulted, undefined, '给了目标不算缺省')
  const again = await h.dispatch.capability.proposeForCapability({ ...input, instruction: '改了也不变' })
  assert.ok(!('ok' in again))
  assert.equal(again.dispatch_id, d.dispatch_id)
  assert.equal(again.instruction, '按下列 Finding 返工', '命中已有记录原样返回')
})

test('缺省目标：对象派工的组合 → 任务内最近一次实现的组合 → 第一个可用组合；都没有 → no_available_target', async () => {
  const h = await dispatchHarness({ f005: { facts: () => DEFAULT_FACTS } })
  const subject = await h.dispatched('m-1', '@claude 实现', [CLAUDE.comboRef])
  const bySubject = await h.dispatch.capability.proposeForCapability({ capabilityId: 'evidence', requestId: 'r-a', roomId: h.room.room_id, behavior: 'implement', instruction: 'i', subjectDispatchId: subject.dispatchId })
  assert.ok(!('ok' in bySubject))
  assert.deepEqual([bySubject.combo_snapshot.combo_ref, bySubject.target_defaulted], [CLAUDE.comboRef, true])
  const byLatest = await h.dispatch.capability.proposeForCapability({ capabilityId: 'evidence', requestId: 'r-b', roomId: h.room.room_id, behavior: 'implement', instruction: 'i' })
  assert.ok(!('ok' in byLatest))
  assert.equal(byLatest.combo_snapshot.combo_ref, CLAUDE.comboRef, '任务内最近一次实现用的组合')
  const empty = await dispatchHarness({ f005: { facts: () => DEFAULT_FACTS } })
  const byCatalog = await empty.dispatch.capability.proposeForCapability({ capabilityId: 'evidence', requestId: 'r-c', roomId: empty.room.room_id, behavior: 'implement', instruction: 'i' })
  assert.ok(!('ok' in byCatalog))
  assert.equal(byCatalog.combo_snapshot.combo_ref, CODEX.comboRef, '目录里第一个可用组合')
  const none = await dispatchHarness({ f005: { facts: () => [] } })
  const r = await none.dispatch.capability.proposeForCapability({ capabilityId: 'evidence', requestId: 'r-d', roomId: none.room.room_id, behavior: 'implement', instruction: 'i' })
  assert.ok('ok' in r && r.ok === false && r.code === 'no_available_target', JSON.stringify(r))
  assert.equal(none.f.store.list('dispatches').filter(d => d.origin === 'capability_recommended').length, 0)
})

test('startCombo verify：新「验证」实例的首派，归属预置并绑定最近未结束的开发实例', async () => {
  const h = await dispatchHarness({ f005: { facts: () => DEFAULT_FACTS } })
  const impl = await h.dispatched('m-1', '@claude 实现', [CLAUDE.comboRef])
  const devInstance = h.f.store.get('dispatches', impl.dispatchId)?.behavior_combo_instance_id
  assert.ok(devInstance !== undefined)
  const d = await h.dispatch.capability.proposeForCapability({ capabilityId: 'evidence', requestId: 'r-v', roomId: h.room.room_id, comboRef: CLAUDE.comboRef, behavior: 'implement', instruction: '为主张设计验证', startCombo: { comboId: 'verify' } })
  assert.ok(!('ok' in d))
  assert.deepEqual([d.behavior_combo_instance_id, d.behavior_node_id, d.behavior_combo_def_version, d.track, d.behavior_bound_instance_id],
    [`bci:${d.dispatch_id}`, 'design', BEHAVIOR_COMBO.verify.version, 'test', devInstance])
})
