/**
 * F016 R2 新增——预览与交付同口径（「验证」组合的节点来源）：推荐草稿的装配预览（`previewContext` 带 `recommendationId`）与确认后
 * 交付装配的任务材料来源一致。
 * - 验证实现（design → impl 的成员推荐，proposed 不带实例归属）：节点追加的必需来源 `plan` = 验证设计的回答，预览须带上、并标必需；
 * - 执行（检视通过的系统推荐，归属预置）：`command_plan` = 验证设计声明的命令清单。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { ContextRef } from '@qiaozhi/orkest-core-domain'

import { answerAndSettle, CODEX, openTaskRoom, reload, sendAndDeliver } from '../f004/helpers.ts'
import { CODEX_REF } from '../f005/helpers.ts'
import { CMD_E2E, CMD_UNIT, callHandoff, childOf, confirmChild, ok } from './flow.ts'
import { createEvidenceJourney } from './harness.ts'
import type { EvidenceJourney } from './harness.ts'

const MATERIAL = new Set(['goal', 'plan', 'history', 'result', 'verdict', 'command_plan', 'finding_brief'])
const materialOf = (refs: readonly Pick<ContextRef, 'role' | 'kind' | 'id'>[]) => refs.filter(r => MATERIAL.has(r.role)).map(r => `${r.role}:${r.kind}:${r.id}`).sort()

async function previewOf(j: EvidenceJourney, roomId: string, recId: string) {
  const rec = reload(j.h, recId)
  const p = await j.h.raw.dispatch.previewContext({ roomId, target: { comboRef: rec.combo_snapshot.combo_ref ?? '' }, mode: rec.mode ?? 'implement', recommendationId: recId })
  assert.ok(p.ok, JSON.stringify(p))
  return p
}

test('预览与交付同口径（R2 新增）：验证实现的预览带验证设计（plan，必需）；执行的预览带命令清单（command_plan）', async () => {
  const j = await createEvidenceJourney()
  try {
    const { task, room } = await openTaskRoom(j.h, '登录锁定')
    const dev = await sendAndDeliver(j.h, { roomId: room.room_id, clientMessageId: 'impl', body: '@codex 实现锁定', mentions: [CODEX], mode: 'implement' })
    await answerAndSettle(j.h, dev.dispatch_id, '已实现锁定。')
    await j.settle()
    const A = ok(await j.evidence.createClaim({ taskId: task.task_id, text: '失败三次锁定', requestId: 'a' }))
    const rec = ok(await j.evidence.designVerification({ taskId: task.task_id, claimIds: [A.id], requestId: 'design' }))
    ok(await j.h.raw.coordinator.confirm(rec.dispatch_id, { idempotencyKey: 'confirm-design' }))
    await j.h.elapseStartWindow()
    const design = reload(j.h, rec.dispatch_id)
    await callHandoff(j, design.dispatch_id, {
      action: 'next_member', combo_ref: CODEX_REF, mode: 'implement', instruction: '按设计写测试', reason: '设计完成',
      evidence: { commands: [{ command: CMD_UNIT, purpose: '单测', claim_ids: [A.id] }, { command: CMD_E2E, purpose: '端到端', claim_ids: [A.id] }] },
    })
    await answerAndSettle(j.h, design.dispatch_id, '设计如上。')
    await j.settle()
    // 验证实现：节点追加的必需来源 plan。
    const implRec = childOf(j, design.dispatch_id)
    assert.ok(implRec !== undefined)
    const implPreview = await previewOf(j, room.room_id, implRec.dispatch_id)
    assert.ok(materialOf(implPreview.groups.flatMap(g => g.items)).includes(`plan:answer:${design.dispatch_id}`), JSON.stringify(implPreview.groups.map(g => g.role)))
    assert.ok(implPreview.requiredRoles?.includes('plan'), '节点追加的必需来源也标「必需」')
    const impl = await confirmChild(j, design.dispatch_id)
    assert.equal(impl.state, 'submitted', impl.failure_code)
    assert.deepEqual(materialOf(implPreview.groups.flatMap(g => g.items)), materialOf(impl.context_refs ?? []), '验证实现：预览与交付一致')
    await callHandoff(j, impl.dispatch_id, { action: 'next_member', combo_ref: CODEX_REF, mode: 'verify', instruction: '检视测试', reason: '写好了' })
    await answerAndSettle(j.h, impl.dispatch_id, '测试写好了。')
    await j.settle()
    const review = await confirmChild(j, impl.dispatch_id)
    await callHandoff(j, review.dispatch_id, { action: 'done', reason: '测试设计合理' })
    await answerAndSettle(j.h, review.dispatch_id, '通过。')
    await j.settle()
    // 执行：系统推荐（归属预置），命令清单来自验证设计声明的 commands。
    const execRec = childOf(j, review.dispatch_id)
    assert.ok(execRec !== undefined)
    const execPreview = await previewOf(j, room.room_id, execRec.dispatch_id)
    assert.ok(execPreview.groups.some(g => g.role === 'command_plan'), JSON.stringify(execPreview.groups.map(g => g.role)))
    const execute = await confirmChild(j, review.dispatch_id)
    assert.equal(execute.state, 'submitted', execute.failure_code)
    assert.deepEqual(materialOf(execPreview.groups.flatMap(g => g.items)), materialOf(execute.context_refs ?? []), '执行：预览与交付一致')
  } finally { await j.close() }
})
