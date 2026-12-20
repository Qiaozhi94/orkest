/**
 * F062（AC-002 / FR-003 / DR-002）：
 * builtin:develop@2 允许 implement -> done -> end；无建议仍停 next=verify；
 * 历史 builtin:develop@1 实例无损可读、可被 F016 capability-propose 绑定，且 impl_error 返工保持 @1 版本不混写 @2。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { BEHAVIOR_COMBO, executionIdOf, outcomeLandingOf } from '@qiaozhi/orkest-core-domain'

import { ProjectionService } from '../src/logic.ts'
import { CLAUDE, CODEX, DEFAULT_FACTS, at, dispatchHarness } from './support/dispatch-harness.ts'
import { answered, delivered, executionOf, reload } from './support/mode-harness.ts'

test('F062 AC-002：develop@2 implement 节点 handoff(action=done) 校验通过且实例派生为 ended=true', async () => {
  const h = await dispatchHarness({ f005: { facts: () => DEFAULT_FACTS } })
  const projection = new ProjectionService({ store: h.f.store, readSessionEvents: h.executors.readSessionEvents })
  try {
    const d = await delivered(h, 'm-1', 'implement')
    assert.equal(d.behavior_combo_def_version, 'builtin:develop@2')
    const exe = executionIdOf(d.dispatch_id)
    const verdict = await h.executors.hostToolRegistration!.onCall({
      executionId: exe, toolName: 'handoff', callSeq: 1, args: { action: 'done', reason: '代码已拉取完毕，无需检视' }, via: 'callback',
    })
    assert.equal(verdict.ok, true, verdict.text)
    const exec = executionOf(h, d.dispatch_id)!
    h.executors.writeTurn(exec.executor_session_id, exec.execution_id, 'completed', '已完成拉取。')
    await h.emit(exec.executor_session_id, { kind: 'turn_completed', ...at() })
    await h.dispatch.idle()

    const [inst] = projection.comboInstances(h.room.room_id)
    assert.ok(inst)
    assert.equal(inst.defVersion, 'builtin:develop@2')
    assert.equal(inst.ended, true)
    assert.equal(inst.nextNodeId, undefined)
  } finally { await h.f.close() }
})

test('F062 AC-002：develop@2 implement 节点未给建议时仍导向 next=verify；给 next_member+verify 仍产推荐卡', async () => {
  const h = await dispatchHarness({ f005: { facts: () => DEFAULT_FACTS } })
  const projection = new ProjectionService({ store: h.f.store, readSessionEvents: h.executors.readSessionEvents })
  try {
    const d = await answered(h, 'm-1', 'implement', '改好了，未调 handoff。')
    const inst = projection.comboInstances(h.room.room_id).find(i => i.id === d.behavior_combo_instance_id)
    assert.ok(inst)
    assert.equal(inst.ended, false)
    assert.equal(inst.nextNodeId, 'verify')
    assert.equal(inst.nextBehavior, 'verify')

    const d2 = await delivered(h, 'm-2', 'implement', [CLAUDE.comboRef])
    const verdict = await h.executors.hostToolRegistration!.onCall({
      executionId: executionIdOf(d2.dispatch_id), toolName: 'handoff', callSeq: 1,
      args: { action: 'next_member', combo_ref: CODEX.comboRef, mode: 'verify', instruction: '请检视改动', reason: '需要检视' }, via: 'callback',
    })
    assert.equal(verdict.ok, true, verdict.text)
  } finally { await h.f.close() }
})

test('F062 AC-002：历史 builtin:develop@1 实例可读、可被 F016 绑定且 impl_error 返工继承 @1 版本', async () => {
  const h = await dispatchHarness({ f005: { facts: () => DEFAULT_FACTS } })
  const projection = new ProjectionService({ store: h.f.store, readSessionEvents: h.executors.readSessionEvents })
  try {
    const legacy = await answered(h, 'm-legacy', 'implement', '历史实现')
    const legacyStored = reload(h, legacy.dispatch_id)
    // 将该实例改写为历史 builtin:develop@1，模拟升级前已落盘的进行中开发实例
    await h.f.store.put('dispatches', { ...legacyStored, behavior_combo_def_version: 'builtin:develop@1' })

    const inst = projection.comboInstances(h.room.room_id).find(i => i.id === legacyStored.behavior_combo_instance_id)
    assert.ok(inst)
    assert.equal(inst.defVersion, 'builtin:develop@1')
    assert.equal(inst.ended, false)

    // F016 capability-propose 应能识别并绑定历史 @1 开发实例
    const proposed = await h.dispatch.capability.proposeForCapability({
      capabilityId: 'evidence', requestId: 'req-v1', roomId: h.room.room_id, behavior: 'implement', instruction: '设计验证',
      comboRef: CLAUDE.comboRef, startCombo: { comboId: 'verify', boundInstanceId: legacyStored.behavior_combo_instance_id! },
    })
    assert.ok(!('ok' in proposed), 'ok' in proposed ? proposed.message : '')
    assert.equal(proposed.behavior_bound_instance_id, legacyStored.behavior_combo_instance_id)

    // 当验证实例的 execute 节点产出 impl_error 时，outcomeLandingOf 必须继承目标开发实例的 @1 版本
    const execDsp = {
      ...proposed,
      dispatch_id: 'dsp_exec_v1',
      mode: 'execute' as const,
      behavior_node_id: 'execute',
      behavior_combo_def_version: BEHAVIOR_COMBO.verify.version,
      state: 'settled' as const,
      node_outcome: { outcome: 'impl_error' as const, source: 'evidence_check' as const, check_ref: 'check:exe', recorded_at: h.f.now() },
    }
    const landing = outcomeLandingOf(execDsp, [reload(h, legacy.dispatch_id), execDsp])
    assert.equal(landing.kind, 'recommend')
    if (landing.kind === 'recommend') {
      assert.equal(landing.def.version, 'builtin:develop@1', '向历史 @1 实例返工不得混写 @2 版本')
    }
  } finally { await h.f.close() }
})
