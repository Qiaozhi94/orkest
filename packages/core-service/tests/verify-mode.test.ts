/**
 * F004 T015：验证模式（spec FR-004 / FR-005 / DR-003 / TR-002、AC-005 / AC-006；design §5 第 4 步）。
 *
 * 冷启动 + 新会话 + 新参与者；组合不同且未扩大 → independent、相同 → correlated；independence.subjectDispatchId 写入
 * 被验证派工；改选被验证派工不改变 overridden；非验证模式不写 independence。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { defaultMemberIdOf } from '@qiaozhi/orkest-core-domain'

import { CLAUDE, CODEX, dispatchHarness } from './support/dispatch-harness.ts'
import { answered, delivered, executionOf, promptOf } from './support/mode-harness.ts'

test('冷启动、新会话、新参与者；同组合 → correlated（相关性注记），不同组合 → independent', async () => {
  const h = await dispatchHarness()
  try {
    const impl = await answered(h, 'm-1', 'implement', '写好了。')
    const same = await delivered(h, 'm-s', 'verify', [CODEX.comboRef], { subjectDispatchId: impl.dispatch_id })
    const exec = executionOf(h, same.dispatch_id)
    assert.deepEqual([exec?.cold_start, exec?.executor_session_id === executionOf(h, impl.dispatch_id)?.executor_session_id], [true, false])
    assert.notEqual(same.target_participant_id, defaultMemberIdOf(h.room.room_id, CODEX.comboRef))
    assert.deepEqual(same.independence, { verdict: 'correlated', newSession: true, newParticipant: true, sameCombo: true, expanded: false, subjectDispatchId: impl.dispatch_id })
    const other = await delivered(h, 'm-o', 'verify', [CLAUDE.comboRef], { subjectDispatchId: impl.dispatch_id })
    assert.deepEqual([other.independence?.verdict, other.independence?.sameCombo], ['independent', false])
  } finally { await h.f.close() }
})

test('改选被验证派工：结果换成所选那条，不算覆盖（overridden = false）', async () => {
  const h = await dispatchHarness()
  try {
    const a = await answered(h, 'm-a', 'implement', '方案 A。')
    await answered(h, 'm-b', 'implement', '方案 B。', [CLAUDE.comboRef])
    // F016 T042：两个开发实例都在等检视——选归入 A 所在的实例。
    const d = await delivered(h, 'm-v', 'verify', [CODEX.comboRef], { subjectDispatchId: a.dispatch_id, comboInstanceId: a.behavior_combo_instance_id as string })
    assert.deepEqual([d.independence?.subjectDispatchId, d.context_policy?.overridden], [a.dispatch_id, false])
    assert.ok(promptOf(h, d.dispatch_id).includes('方案 A。'))
    assert.equal(promptOf(h, d.dispatch_id).includes('方案 B。'), false)
  } finally { await h.f.close() }
})

test('非验证模式不写 independence', async () => {
  const h = await dispatchHarness()
  try {
    // F033：并行调研不再新派（显式旧值映射为检视），只剩实现 / 讨论两种非检视行为。
    for (const [id, mode] of [['m-1', 'implement'], ['m-3', 'discuss']] as const) {
      const d = await answered(h, id, mode, `${mode} 完成`)
      assert.equal(d.independence, undefined, mode)
    }
  } finally { await h.f.close() }
})
