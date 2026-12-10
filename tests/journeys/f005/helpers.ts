/**
 * F005 层2 旅程验收的辅助函数（tasks.md T101–T107）。
 *
 * 复用 F003 / F004 的旅程测试台（Core 公开服务 + 可控假执行器 + 临时目录里的真实 storage-domain），不 mock Core 内部。
 * 下面的 {@link CoordinatorServices} 与提醒投影是测试轨对服务面的**期望**（design §4），先于实现写下：实现落地、
 * 测试台装配出 `raw.coordinator` / 投影的 `attention` 之后，这里的「未实现」出口自然失效；签名不一致以 design §4 为准修正一侧。
 * 「成员说了什么」一律经 {@link handoff}——它走 Core 在执行器服务上的真实登记（T017），不绕过校验与落库。
 */
import assert from 'node:assert/strict'

import type { HostToolVerdict } from '@qiaozhi/orkest-contracts'
import type { Dispatch, Room } from '@qiaozhi/orkest-core-domain'

import { at, executionOf, reload } from '../f004/helpers.ts'
import type { JourneyHarness } from '../f004/helpers.ts'

export { answerAndSettle, at, CLAUDE, CODEX, createJourneyHarness, executionOf, openTaskRoom, promptOf, reload, send, sendAndDeliver, sendDeliverAndAnswer } from '../f004/helpers.ts'
export type { JourneyHarness } from '../f004/helpers.ts'

/** 旅程里的推荐目标（与 F003 测试台 `resolveCombo` 同一四段格式）。 */
export const CODEX_REF = 'codex/cli-login/gpt-5-codex/medium'
export const CLAUDE_REF = 'claude-code/cli-login/claude-sonnet-4-5/high'

/** `handoff` 入参（design §4：additionalProperties: false，没有上下文范围字段）。 */
export interface HandoffArgs {
  readonly action: 'next_member' | 'pause_until_quota' | 'suggest_downgrade' | 'done'
  readonly combo_ref?: string
  readonly mode?: 'discuss' | 'plan' | 'implement' | 'verify' | 'rework' | 'research'
  readonly instruction?: string
  readonly reason: string
}

/** 期望的 `ctx.orkestCoordinator`（design §4 Core 服务）。拒绝以结构化 `{ ok: false, code, rule? }` 返回。 */
export interface CoordinatorServices {
  listPending(roomId: string): readonly Dispatch[]
  confirm(dispatchId: string, input: { readonly idempotencyKey: string }): Promise<Dispatch | Rejected>
  confirmModified(dispatchId: string, input: { readonly comboRef?: string; readonly mode?: HandoffArgs['mode']; readonly instruction?: string; readonly idempotencyKey: string }): Promise<Dispatch | Rejected>
  reject(dispatchId: string): Promise<Dispatch>
  cancelSchedule(dispatchId: string): Promise<Dispatch>
  askCoordinator(roomId: string, input: { readonly reason: 'no_suggestion' | 'user_asked' | 'quota_replan'; readonly about?: string; readonly idempotencyKey: string }): Promise<CoordinatorCallView | Rejected>
  setRoomCarrier(roomId: string, comboRef: string | null): Promise<Room | Rejected>
  tiers(): readonly { readonly combo_ref: string; readonly tier: string; readonly source: string }[]
  overrideTier(comboRef: string, tier: 'strong' | 'standard' | 'economy'): Promise<unknown>
}

export interface Rejected { readonly ok: false; readonly code: string; readonly rule?: string; readonly message: string }
export interface CoordinatorCallView { readonly id: string; readonly trigger: string; readonly initiated_by: string; readonly outcome: string; readonly subject_dispatch_id?: string; readonly recommended_dispatch_id?: string; readonly failure_reason?: string }
export interface AttentionView { readonly code: string; readonly sourceKey: string; readonly summary?: string; readonly ref: { readonly kind: 'dispatch' | 'coordinator_call'; readonly id: string } }

export function isRejected(value: unknown): value is Rejected {
  return typeof value === 'object' && value !== null && (value as { ok?: unknown }).ok === false
}

/** 取测试台装配的协调服务；T019 之前测试台没有它 → 旅程挂红。 */
export function coordinatorOf(h: JourneyHarness): CoordinatorServices {
  const coordinator = (h.raw as unknown as { coordinator?: CoordinatorServices }).coordinator
  if (coordinator === undefined) throw new Error('未实现：测试台没有 orkestCoordinator（承接 T016 / T019）')
  return coordinator
}

/** 本 Room 的派生提醒（design §4 派生规则表；F003 三类 ∪ 本 Feature）。T024 之前没有 → 旅程挂红。 */
export function attentionOf(h: JourneyHarness, roomId: string): readonly AttentionView[] {
  const attention = (h.raw.projection as unknown as { attention?: (roomId: string) => readonly AttentionView[] }).attention
  if (attention === undefined) throw new Error('未实现：投影没有 attention(roomId)（承接 T024）')
  return attention.call(h.raw.projection, roomId)
}

/** 协调者 dsh 原生载体的 `ctx.llm` 替身（调用次数 + 剧本）。T021 之前测试台没有 → 旅程挂红。 */
export interface LlmDouble {
  readonly calls: readonly unknown[]
  /** 下一次调用时模型「调用 recommend」的参数；不设 = 不调用工具。 */
  script(recommend: Record<string, unknown> | undefined): void
}
export function llmOf(h: JourneyHarness): LlmDouble {
  const llm = (h.raw as { llm?: LlmDouble }).llm
  if (llm === undefined) throw new Error('未实现：测试台没有 ctx.llm 替身（承接 T021）')
  return llm
}

/** 推进协调服务的排期时钟到给定时刻并跑完到点检查。T020 之前没有 → 旅程挂红。 */
export async function advanceScheduleTo(h: JourneyHarness, epochMs: number): Promise<void> {
  const advance = (h.raw as { advanceScheduleTo?: (ms: number) => Promise<void> }).advanceScheduleTo
  if (advance === undefined) throw new Error('未实现：测试台没有排期时钟（承接 T020）')
  await advance(epochMs)
}

const callSeqs = new Map<string, number>()

/** 模拟派工里的成员调用一次 `handoff`（经 Core 在执行器服务上的真实登记，盖本次执行的 executionId）。 */
export async function handoff(h: JourneyHarness, dispatchId: string, args: HandoffArgs, via: 'callback' | 'observed' = 'callback'): Promise<HostToolVerdict> {
  const exec = executionOf(h, dispatchId)
  const callSeq = (callSeqs.get(exec.executor_session_id) ?? 0) + 1
  callSeqs.set(exec.executor_session_id, callSeq)
  return h.executor.callHostTool({ executionId: exec.execution_id, toolName: 'handoff', callSeq, args, via })
}

/** 以某派工为父的推荐派工（`proposed` 或已处理）。 */
export function recommendationsOf(h: JourneyHarness, parentDispatchId: string): readonly Dispatch[] {
  return (h.raw.store.list('dispatches') as readonly (Dispatch & { parent_dispatch_id?: string })[])
    .filter(d => d.parent_dispatch_id === parentDispatchId)
}

export function onlyRecommendation(h: JourneyHarness, parentDispatchId: string): Dispatch & { recommendation_outcome?: string; not_before?: string } {
  const recs = recommendationsOf(h, parentDispatchId)
  assert.equal(recs.length, 1, `预期 1 条以 ${parentDispatchId} 为父的推荐，实际 ${recs.length}`)
  return reload(h, (recs[0] as Dispatch).dispatch_id) as Dispatch & { recommendation_outcome?: string; not_before?: string }
}

/**
 * 旁路（observed）受理还卡在额度探测上时让派工结算：只投递回答与轮次结束、不等终态钩子（钩子里的落推荐 / 仲裁要等受理），
 * 等到派工写成终态为止。返回后由调用方放行探测，再等受理与钩子跑完。
 */
export async function settleWhileIntakeHeld(h: JourneyHarness, dispatchId: string, answer: string): Promise<void> {
  const exec = executionOf(h, dispatchId)
  h.executor.writeAnsweredTurn(exec.executor_session_id, exec.execution_id, answer)
  h.raw.executors.emit(exec.executor_session_id, { kind: 'turn_completed', ...at })
  for (let i = 0; i < 100 && reload(h, dispatchId).state !== 'settled'; i++) await new Promise(resolve => { setTimeout(resolve, 2) })
  assert.equal(reload(h, dispatchId).state, 'settled', '受理还卡在探测上，派工已经结算')
}
