/**
 * F004 层2 旅程验收的辅助函数（tasks.md T101–T107）。
 *
 * 复用 F003 的旅程测试台（Core 公开服务 + 可控假执行器 + 临时目录里的真实 storage-domain），这里只加模式相关的
 * 辅助。记录字段用 core-domain 的真实类型（T011 落地）；`send` 的 F004 入参是测试轨对服务面的**期望**（spec IR-002），
 * T012 落地后改为从 `@qiaozhi/orkest-core-service` 导入，签名不一致以 design §4 为准修正一侧。「Core 下发了什么」一律以假执行器记录的实际 prompt 断言。
 */
import assert from 'node:assert/strict'

import type { ContextOverride, ContextRef, ContextRole, Dispatch, ExecutionRef, PasteMark, Room, SourceKey, WorkMode } from '@qiaozhi/orkest-core-domain'

import type { JourneyHarness, Mention } from '../f003/harness.ts'

export { createJourneyHarness, openTaskRoom } from '../f003/harness.ts'
export type { JourneyHarness } from '../f003/harness.ts'

export const CODEX: Mention = { comboRef: 'codex/cli-login/gpt-5-codex/medium' }
export const CLAUDE: Mention = { comboRef: 'claude-code/cli-login/claude-sonnet-4-5/high' }
export const at = { at: 1_790_000_000_000, elapsedMs: 0 }

export type { ContextRef as ContextRefView, ContextRole, WorkMode } from '@qiaozhi/orkest-core-domain'

/** design §3 的 F004 字段已进 core-domain 的 `Dispatch`（T011）；保留别名，旅程读起来更直白。 */
export type F004Dispatch = Dispatch

/** spec IR-002：`send` 追加的 optional 入参。 */
export interface F004SendInput {
  readonly roomId: string
  readonly clientMessageId: string
  readonly body: string
  readonly mentions: readonly Mention[]
  readonly mode?: WorkMode
  readonly override?: { readonly removed?: readonly SourceKey[]; readonly expanded?: ContextOverride['expanded'] }
  readonly subjectDispatchId?: string
  readonly pasteMarks?: readonly PasteMark[]
  /** F033：检视对象为文件路径。 */
  readonly subjectPaths?: readonly string[]
}

/** 提交一条带模式的派工；只返回本次新建的派工（旅程默认每条消息 @ 一个成员）。 */
export async function send(h: JourneyHarness, input: F004SendInput): Promise<F004Dispatch> {
  const r = await h.dispatch.send(input)
  if (!r.ok) throw new Error(`send 被拒：${r.code}: ${r.message}`)
  assert.equal(r.dispatches.length, 1, `预期新建 1 条派工，实际 ${r.dispatches.length}（steers ${r.steers.length}）`)
  return r.dispatches[0] as F004Dispatch
}

/** 提交并让启动窗口到期、完成交付。 */
export async function sendAndDeliver(h: JourneyHarness, input: F004SendInput): Promise<F004Dispatch> {
  const d = await send(h, input)
  await h.elapseStartWindow()
  return reload(h, d.dispatch_id)
}

/** 提交、交付并以给定回答结算（本轮在会话日志里完整写入，再发 turn_completed）。 */
export async function sendDeliverAndAnswer(h: JourneyHarness, input: F004SendInput, answer: string): Promise<F004Dispatch> {
  const d = await sendAndDeliver(h, input)
  await answerAndSettle(h, d.dispatch_id, answer)
  return reload(h, d.dispatch_id)
}

export async function answerAndSettle(h: JourneyHarness, dispatchId: string, answer: string): Promise<void> {
  const exec = executionOf(h, dispatchId)
  h.executor.writeAnsweredTurn(exec.executor_session_id, exec.execution_id, answer)
  await h.executor.emit(exec.executor_session_id, { kind: 'turn_completed', ...at })
}

export function reload(h: JourneyHarness, dispatchId: string): F004Dispatch {
  const d = h.raw.store.get('dispatches', dispatchId)
  assert.ok(d, `派工不存在：${dispatchId}`)
  return d as F004Dispatch
}

export function executionOf(h: JourneyHarness, dispatchId: string): ExecutionRef {
  const exec = h.projection.executionsOf(dispatchId)[0]
  assert.ok(exec, `派工 ${dispatchId} 没有 ExecutionRef（未交付？state = ${reload(h, dispatchId).state}）`)
  return exec
}

/** 假执行器实际收到的输入（start 或 continue），按 executionId 定位。 */
export function promptOf(h: JourneyHarness, dispatchId: string): string {
  const exec = executionOf(h, dispatchId)
  const call = [...h.executor.calls.start, ...h.executor.calls.continue].find(c => c.executionId === exec.execution_id)
  assert.ok(call, `假执行器没有收到派工 ${dispatchId} 的输入`)
  return call.prompt
}

/**
 * 交给执行器的输入里的任务材料部分：去掉 F005 的「协作元信息（Orkest 工作台附加，不是任务材料）」段——它每次派工都下发、按设计带任务目标，
 * 「某来源已在会话中、不重复下发」的断言只针对任务材料。
 */
export function taskMaterialOf(prompt: string): string {
  const start = prompt.indexOf('协作元信息（Orkest 工作台附加，不是任务材料）：')
  if (start < 0) return prompt
  // F033：指令段标题带行为说明（「本次指令（检视：…）：」），按前缀找段首。
  const end = prompt.indexOf('本次指令', start)
  return prompt.slice(0, start) + (end < 0 ? '' : prompt.slice(end))
}

/** 本派工是否交给过执行器（start / continue 任一次）。 */
export function handedOff(h: JourneyHarness, dispatchId: string): boolean {
  return h.projection.executionsOf(dispatchId).length > 0
}

export function refsOf(d: F004Dispatch, role?: ContextRole): readonly ContextRef[] {
  assert.ok(d.context_refs, `派工 ${d.dispatch_id} 没有 context_refs`)
  return role === undefined ? d.context_refs : d.context_refs.filter(r => r.role === role)
}

export function messageIdOfBody(h: JourneyHarness, room: Room, body: string): string {
  const m = h.projection.messagesOf(room.room_id).find(x => x.body === body)
  assert.ok(m, `找不到消息：${body}`)
  return m.message_id
}
