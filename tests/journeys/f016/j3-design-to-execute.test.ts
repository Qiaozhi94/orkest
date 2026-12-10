/**
 * F016-CODE-054 回归（旅程 J3 的按钮主路径，`US-005`, `AC-010`～`AC-012`；design §5「验证」组合表、§4「推荐的缺省目标」）：
 * 验收视图的「为主张设计验证」不带 `comboRef`，走完 设计 → 实现 → 检视 → 执行。
 *
 * 「验证」的 `design --handoff--> impl` 是 `same_author_or_suggested` 边（不是 fail 边）：设计成员 `next_member` 之后，实现推荐的目标
 * 是设计派工的作者（新编号成员、同一会话），不是建议组合的缺省成员——缺省流程里那就是开发实现者，续用其会话必 `track_violation`。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { answerAndSettle, CODEX, openTaskRoom, reload, sendAndDeliver } from '../f004/helpers.ts'
import { CODEX_REF } from '../f005/helpers.ts'
import { CMD_E2E, CMD_UNIT, callHandoff, checkOf, childOf, confirmChild, ok, run, runExecute } from './flow.ts'
import { createEvidenceJourney } from './harness.ts'

test('J3 按钮路径（不带 comboRef）走完设计 → 实现 → 检视 → 执行：实现回到设计作者，两步都不 track_violation', async () => {
  const j = await createEvidenceJourney()
  try {
    const { task, room } = await openTaskRoom(j.h, '登录锁定')
    const dev = await sendAndDeliver(j.h, { roomId: room.room_id, clientMessageId: 'impl', body: '@codex 实现锁定', mentions: [CODEX], mode: 'implement' })
    await answerAndSettle(j.h, dev.dispatch_id, '已实现锁定。')
    await j.settle()
    const implementer = reload(j.h, dev.dispatch_id).target_participant_id
    const A = ok(await j.evidence.createClaim({ taskId: task.task_id, text: '失败三次锁定', requestId: 'a' }))
    const B = ok(await j.evidence.createClaim({ taskId: task.task_id, text: '十五分钟后解锁', requestId: 'b' }))
    // 与验收视图的按钮同形：不带 comboRef（缺省组合 = 任务内最近一次实现的组合，即 Codex）。
    const rec = ok(await j.evidence.designVerification({ taskId: task.task_id, claimIds: [A.id, B.id], requestId: 'design' }))
    ok(await j.h.raw.coordinator.confirm(rec.dispatch_id, { idempotencyKey: 'confirm-design' }))
    await j.h.elapseStartWindow()
    const design = reload(j.h, rec.dispatch_id)
    assert.deepEqual([design.state, design.failure_code, design.behavior_node_id, design.combo_snapshot.combo_ref], ['submitted', undefined, 'design', CODEX_REF])
    assert.notEqual(design.target_participant_id, implementer, '设计不落开发实现者')
    // 设计成员建议交给 Codex 实现（与复现同形：建议组合就是开发实现者的组合）。
    await callHandoff(j, design.dispatch_id, {
      action: 'next_member', combo_ref: CODEX_REF, mode: 'implement', instruction: '按设计写测试', reason: '设计完成',
      evidence: { commands: [{ command: CMD_UNIT, purpose: '单测', claim_ids: [A.id] }, { command: CMD_E2E, purpose: '端到端', claim_ids: [B.id] }] },
    })
    await answerAndSettle(j.h, design.dispatch_id, '设计如上。')
    await j.settle()
    const implRec = childOf(j, design.dispatch_id)
    assert.equal(implRec?.target_participant_id, design.target_participant_id, '实现推荐回到设计作者（same_author_or_suggested）')
    const impl = await confirmChild(j, design.dispatch_id)
    assert.deepEqual([impl.state, impl.failure_code, impl.behavior_node_id, impl.track], ['submitted', undefined, 'impl', 'test'])
    assert.equal(impl.target_participant_id, design.target_participant_id, 'impl.target === design.target')
    assert.notEqual(impl.target_participant_id, implementer)
    // 检视冷启动（新成员）；执行成员缺省取检视的组合（Codex 在可取证白名单内），夹具按 Codex 的日志形态。
    await callHandoff(j, impl.dispatch_id, { action: 'next_member', combo_ref: CODEX_REF, mode: 'verify', instruction: '检视测试', reason: '写好了' })
    await answerAndSettle(j.h, impl.dispatch_id, '测试写好了。')
    await j.settle()
    const review = await confirmChild(j, impl.dispatch_id)
    assert.deepEqual([review.state, review.failure_code, review.behavior_node_id], ['submitted', undefined, 'review'])
    await callHandoff(j, review.dispatch_id, { action: 'done', reason: '测试设计合理' })
    await answerAndSettle(j.h, review.dispatch_id, '通过。')
    await j.settle()
    const execute = await confirmChild(j, review.dispatch_id)
    assert.deepEqual([execute.state, execute.failure_code, execute.behavior_node_id], ['submitted', undefined, 'execute'])
    await runExecute(j, execute, [run(CMD_UNIT, 0), run(CMD_E2E, 0)], { action: 'done', reason: '全过' })
    assert.equal(checkOf(j, execute)?.verdict, 'pass')
    assert.equal(childOf(j, execute.dispatch_id), undefined, '执行全过：实例结束、不落推荐')
  } finally { await j.close() }
})
