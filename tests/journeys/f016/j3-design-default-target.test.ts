/**
 * F016-CODE-009 回归（旅程 J3 的入口，`US-005`, `AC-010`；design §4「推荐的缺省目标」）：验收视图的「为主张设计验证」不带 `comboRef`。
 *
 * 缺省组合按 §4 顺序落到「任务内最近一次实现」的组合（这里是 Codex），而设计节点的行为是「实现」（非冷启动）：若目标映射为该组合的
 * 缺省成员，就是开发实现者本人、续用其会话 → 测试轨看到实现轨，交付必 `track_violation`。新「验证」实例的首派因此落该组合的新编号成员
 * （新会话），与绑定开发实例的同组合只作注记（`cross_track_same_combo`，ADR-0013 Q-3）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { answerAndSettle, CODEX, openTaskRoom, reload, sendAndDeliver } from '../f004/helpers.ts'
import { CODEX_REF } from '../f005/helpers.ts'
import { ok } from './flow.ts'
import { createEvidenceJourney } from './harness.ts'

test('J3 为主张设计验证不带 comboRef：缺省目标不是开发实现者，设计派工交付、不 track_violation', async () => {
  const j = await createEvidenceJourney()
  try {
    const { task, room } = await openTaskRoom(j.h, '登录锁定')
    const dev = await sendAndDeliver(j.h, { roomId: room.room_id, clientMessageId: 'impl', body: '@codex 实现锁定', mentions: [CODEX], mode: 'implement' })
    await answerAndSettle(j.h, dev.dispatch_id, '已实现锁定。')
    await j.settle()
    const implementer = reload(j.h, dev.dispatch_id)
    const A = ok(await j.evidence.createClaim({ taskId: task.task_id, text: '失败三次锁定', requestId: 'a' }))
    // 与验收视图的按钮同形：不带 comboRef。
    const rec = ok(await j.evidence.designVerification({ taskId: task.task_id, claimIds: [A.id], requestId: 'design' }))
    const proposed = reload(j.h, rec.dispatch_id)
    assert.deepEqual([proposed.combo_snapshot.combo_ref, proposed.target_defaulted], [CODEX_REF, true], '缺省组合：任务内最近一次实现的组合')
    assert.notEqual(proposed.target_participant_id, implementer.target_participant_id, '不是开发实现者本人')
    ok(await j.h.raw.coordinator.confirm(rec.dispatch_id, { idempotencyKey: 'confirm-design' }))
    await j.h.elapseStartWindow()
    const design = reload(j.h, rec.dispatch_id)
    assert.deepEqual([design.state, design.failure_code, design.track, design.behavior_node_id], ['submitted', undefined, 'test', 'design'])
    assert.deepEqual(design.cross_track_same_combo, [dev.dispatch_id], '同组合只作注记')
    const member = j.h.raw.store.get('participants', design.target_participant_id)
    assert.deepEqual([member?.room_id, member?.state, member?.combo_ref], [room.room_id, 'active', CODEX_REF], '新编号成员已建')
  } finally { await j.close() }
})
