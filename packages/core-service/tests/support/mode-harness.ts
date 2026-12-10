/**
 * F004 服务层测试的小工具：在 dispatchHarness 之上按工作模式派工、交付并以给定回答结算。
 */
import assert from 'node:assert/strict'

import { executionIdOf } from '@qiaozhi/orkest-core-domain'
import type { Dispatch, ExecutionRef, WorkMode } from '@qiaozhi/orkest-core-domain'

import type { SendInput } from '../../src/logic.ts'
import { at, CLAUDE, CODEX, dispatchHarness } from './dispatch-harness.ts'

export type ModeHarness = Awaited<ReturnType<typeof dispatchHarness>>

export async function sendMode(h: ModeHarness, id: string, mode: WorkMode, refs: readonly string[] = [CODEX.comboRef], extra: Partial<SendInput> = {}): Promise<Dispatch> {
  const r = await h.dispatch.send({ roomId: h.room.room_id, clientMessageId: id, body: `@成员 ${id}`, mentions: refs.map(comboRef => ({ comboRef })), mode, ...extra })
  assert.ok(r.ok, r.ok ? '' : `${r.code}: ${r.message}`)
  assert.equal(r.dispatches.length, 1)
  return r.dispatches[0]!
}

export function reload(h: ModeHarness, dispatchId: string): Dispatch {
  const d = h.f.store.get('dispatches', dispatchId)
  assert.ok(d)
  return d
}

export function executionOf(h: ModeHarness, dispatchId: string): ExecutionRef | undefined {
  return h.f.store.get('executions', executionIdOf(dispatchId))
}

/** 派工并交付（启动窗口到期）。 */
export async function delivered(h: ModeHarness, id: string, mode: WorkMode, refs?: readonly string[], extra?: Partial<SendInput>): Promise<Dispatch> {
  const d = await sendMode(h, id, mode, refs, extra)
  await h.elapse()
  return reload(h, d.dispatch_id)
}

/** 派工、交付并以给定回答结算。 */
export async function answered(h: ModeHarness, id: string, mode: WorkMode, answer: string, refs?: readonly string[], extra?: Partial<SendInput>): Promise<Dispatch> {
  const d = await delivered(h, id, mode, refs, extra)
  const exec = executionOf(h, d.dispatch_id)
  assert.ok(exec, `派工未交付：${reload(h, d.dispatch_id).state} ${reload(h, d.dispatch_id).failure_code ?? ''}`)
  h.executors.writeTurn(exec.executor_session_id, exec.execution_id, 'completed', answer)
  await h.emit(exec.executor_session_id, { kind: 'turn_completed', ...at() })
  // 时间在回答之后前进：之后的派工在它结算之后才提交（adoption 判定按时间戳严格先后，FR-009）。
  h.f.tick()
  return reload(h, d.dispatch_id)
}

/** 假执行器收到的本派工输入（start 或 continue）。 */
export function promptOf(h: ModeHarness, dispatchId: string): string {
  const exe = executionIdOf(dispatchId)
  const call = [...h.executors.calls.start, ...h.executors.calls.continue].find(c => c.executionId === exe)
  assert.ok(call, `执行器没有收到 ${dispatchId}`)
  return call.prompt
}

/**
 * F033：检视一条派工并给出结论（旧值 rework 不再新派，「返工」= 开发里检视不通过后回到实现）。测试台须带 handoff 受理（f005）。
 * fail → handoff next_member + 实现；pass → done。
 */
export async function reviewed(h: ModeHarness, id: string, subject: string, verdict: 'fail' | 'pass', combo = CLAUDE.comboRef, answer?: string): Promise<Dispatch> {
  // F016 T042：多个开发实例都在等检视时须选归入哪个——检视归入被检视派工所在的实例（输入框「归入」的选择）。
  const instance = reload(h, subject).behavior_combo_instance_id
  const v = await delivered(h, id, 'verify', [combo], { subjectDispatchId: subject, ...(instance === undefined ? {} : { comboInstanceId: instance }) })
  const registration = h.executors.hostToolRegistration
  assert.ok(registration, '测试台没有登记 handoff（用 dispatchHarness({ f005 })）')
  const args = verdict === 'fail' ? { action: 'next_member', combo_ref: CODEX.comboRef, mode: 'implement', instruction: '按意见改', reason: '不通过' } : { action: 'done', reason: '通过' }
  assert.equal((await registration.onCall({ executionId: executionIdOf(v.dispatch_id), toolName: 'handoff', callSeq: 1, args, via: 'callback' })).ok, true)
  const exec = executionOf(h, v.dispatch_id)
  assert.ok(exec)
  h.executors.writeTurn(exec.executor_session_id, exec.execution_id, 'completed', answer ?? (verdict === 'fail' ? '不通过。' : '通过。'))
  await h.emit(exec.executor_session_id, { kind: 'turn_completed', ...at() })
  h.f.tick()
  return reload(h, v.dispatch_id)
}
