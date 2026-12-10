/**
 * F016 旅程的共用流程：走到「验证」组合的执行派工（J3 / J5）。只经 Core 与插件的服务入口驱动，执行器用替身。
 */
import assert from 'node:assert/strict'

import { executionIdOf } from '@qiaozhi/orkest-core-domain'
import type { Dispatch } from '@qiaozhi/orkest-core-domain'

import type { FakeToolCall } from '../../../packages/core-service/tests/support/fake-executors.ts'
import { answerAndSettle, at, CODEX, executionOf, openTaskRoom, reload, sendAndDeliver } from '../f004/helpers.ts'
import { CLAUDE_REF, CODEX_REF } from '../f005/helpers.ts'
import type { EvidenceJourney } from './harness.ts'

export const ok = <T>(v: T): Exclude<T, { ok: false }> => {
  assert.ok(!(typeof v === 'object' && v !== null && (v as { ok?: unknown }).ok === false), JSON.stringify(v))
  return v as Exclude<T, { ok: false }>
}
export async function callHandoff(j: EvidenceJourney, dispatchId: string, args: Record<string, unknown>): Promise<void> {
  const v = await j.h.executor.callHostTool({ executionId: executionIdOf(dispatchId), toolName: 'handoff', callSeq: 1, args, via: 'callback' })
  assert.equal(v.ok, true, v.text)
}
export const childOf = (j: EvidenceJourney, parent: string): Dispatch | undefined => j.h.raw.store.list('dispatches').find(d => d.parent_dispatch_id === parent && d.state === 'proposed')
export async function confirmChild(j: EvidenceJourney, parent: string): Promise<Dispatch> {
  const rec = childOf(j, parent)
  assert.ok(rec !== undefined, `${parent} 之后应有推荐`)
  ok(await j.h.raw.coordinator.confirm(rec.dispatch_id, { idempotencyKey: `confirm-${rec.dispatch_id}` }))
  await j.h.elapseStartWindow()
  await j.settle()
  return reload(j.h, rec.dispatch_id)
}

export const CMD_UNIT = 'pnpm test lockout'
export const CMD_E2E = 'pnpm e2e unlock'
export const run = (command: string, exitCode: number): FakeToolCall => ({ name: 'exec_command', input: { command: `/bin/bash -lc '${command}'`, actions: [command] }, output: { exitCode, aggregatedOutput: `ran ${command}`, status: 'completed' } })

/** 走到「执行」推荐被确认、执行派工已交付：返回执行派工与绑定的开发实例 id。 */
export async function toExecute(j: EvidenceJourney) {
  const { task, room } = await openTaskRoom(j.h, '登录锁定')
  const dev = await sendAndDeliver(j.h, { roomId: room.room_id, clientMessageId: 'impl', body: '@codex 实现锁定', mentions: [CODEX], mode: 'implement' })
  await answerAndSettle(j.h, dev.dispatch_id, '已实现锁定。')
  await j.settle()
  const devInstance = reload(j.h, dev.dispatch_id).behavior_combo_instance_id
  assert.ok(devInstance !== undefined)
  const A = ok(await j.evidence.createClaim({ taskId: task.task_id, text: '失败三次锁定', requestId: 'a' }))
  const B = ok(await j.evidence.createClaim({ taskId: task.task_id, text: '十五分钟后解锁', requestId: 'b' }))
  // 「为主张设计验证」：验证实例的入口（测试轨、绑定开发实例）。
  const rec = ok(await j.evidence.designVerification({ taskId: task.task_id, claimIds: [A.id, B.id], comboRef: CLAUDE_REF, requestId: 'design' }))
  ok(await j.h.raw.coordinator.confirm(rec.dispatch_id, { idempotencyKey: 'confirm-design' }))
  await j.h.elapseStartWindow()
  const design = reload(j.h, rec.dispatch_id)
  assert.deepEqual([design.behavior_node_id, design.track, design.behavior_bound_instance_id], ['design', 'test', devInstance])
  await callHandoff(j, design.dispatch_id, {
    action: 'next_member', combo_ref: CLAUDE_REF, mode: 'implement', instruction: '按设计写测试', reason: '设计完成',
    evidence: { commands: [{ command: CMD_UNIT, purpose: '单测', claim_ids: [A.id] }, { command: CMD_E2E, purpose: '端到端', claim_ids: [B.id] }] },
  })
  await answerAndSettle(j.h, design.dispatch_id, '设计如上。')
  await j.settle()
  const verifyInstance = design.behavior_combo_instance_id!
  // 直接派「实现」：候选里有验证实例 → 须选归属。
  const pick = await j.h.dispatch.send({ roomId: room.room_id, clientMessageId: 'direct', body: '@codex 再改改', mentions: [CODEX], mode: 'implement' })
  assert.ok(!pick.ok && pick.code === 'combo_instance_mismatch', JSON.stringify(pick))
  // 测试轨派给开发实现的同一成员（续用其会话 → 装配到实现轨回答）：track_violation，不交付。
  const leak = await j.h.dispatch.send({ roomId: room.room_id, clientMessageId: 'leak', body: '@codex 写测试', mentions: [CODEX], mode: 'implement', comboInstanceId: verifyInstance } as never)
  assert.ok(leak.ok, JSON.stringify(leak))
  await j.h.elapseStartWindow()
  assert.deepEqual([reload(j.h, leak.dispatches[0]!.dispatch_id).state, reload(j.h, leak.dispatches[0]!.dispatch_id).failure_code], ['failed', 'track_violation'])
  // 验证实现（推荐：同作者）→ 验证检视（冷启动）→ done。
  const impl = await confirmChild(j, design.dispatch_id)
  assert.equal(impl.behavior_node_id, 'impl')
  await callHandoff(j, impl.dispatch_id, { action: 'next_member', combo_ref: CODEX_REF, mode: 'verify', instruction: '检视测试', reason: '写好了' })
  await answerAndSettle(j.h, impl.dispatch_id, '测试写好了。')
  await j.settle()
  const review = await confirmChild(j, impl.dispatch_id)
  assert.equal(review.behavior_node_id, 'review')
  await callHandoff(j, review.dispatch_id, { action: 'done', reason: '测试设计合理' })
  await answerAndSettle(j.h, review.dispatch_id, '通过。')
  await j.settle()
  const execRec = childOf(j, review.dispatch_id)
  assert.deepEqual([execRec?.mode, execRec?.behavior_node_id, execRec?.target_defaulted, execRec?.recommendation?.rule], ['execute', 'execute', true, 'system_edge'])
  const execute = await confirmChild(j, review.dispatch_id)
  return { task, room, execute, devInstance, A, B }
}

export async function runExecute(j: EvidenceJourney, d: Dispatch, tools: readonly FakeToolCall[], args: Record<string, unknown>): Promise<void> {
  await callHandoff(j, d.dispatch_id, args)
  const exe = executionOf(j.h, d.dispatch_id)
  j.h.raw.executors.writeTurn(exe.executor_session_id, exe.execution_id, 'completed', '执行完毕。', tools)
  await j.h.executor.emit(exe.executor_session_id, { kind: 'turn_completed', ...at })
  await j.settle()
}
export const checkOf = (j: EvidenceJourney, d: Dispatch) => j.rt.store.get('command_checks', executionIdOf(d.dispatch_id))

