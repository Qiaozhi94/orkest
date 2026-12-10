/**
 * F020 T011：提醒码 → 通知类型（design §4「通知类型映射与桌面正文」；spec FR-001）。
 *
 * 设置按通知类型开关，所以每个强提醒码必须落到四类之一；弱提醒（`member_done_discussion`）不通知。
 * `ATTENTION_CODES` 只增不删：本表由 `tests/kind-map.test.ts` 与全集逐个对齐（新增码不补映射即红）；运行时遇到
 * 未登记的码（Core 先升级、插件后升级）归 `decide`，并返回 `registered: false` 让调用方写一行 warn——本模块无 IO。
 *
 * 弱提醒集合直接取 core-domain 的 `WEAK_ATTENTION_CODES`（无 `apply` 的库包，可 value-import，不触静默失效 #5）。
 */
import { WEAK_ATTENTION_CODES, type AttentionCode } from '@qiaozhi/orkest-core-domain'

import type { NotifyKind } from './types.ts'

/** 会通知的提醒码（= `ATTENTION_CODES` 去掉 `WEAK_ATTENTION_CODES`；类型层与值层的对齐由单测锁住）。 */
export type StrongAttentionCode = Exclude<AttentionCode, 'member_done_discussion'>

/** design §4 映射表。 */
export const KIND_OF_CODE: Readonly<Record<StrongAttentionCode, NotifyKind>> = Object.freeze({
  waiting_approval: 'approval',
  waiting_input: 'approval',
  recommendation_pending: 'decide',
  suggestions_conflict: 'decide',
  member_done_no_suggestion: 'decide',
  member_done_nothing_next: 'decide',
  coordinator_nothing_next: 'decide',
  schedule_due: 'decide',
  schedule_postponed: 'decide',
  verify_no_verdict: 'verify',
  verify_needs_user: 'verify',
  execute_awaiting_check: 'verify',
  failed: 'problem',
  unknown: 'problem',
  coordinator_failed: 'problem',
})

/** 通知类型的显示名（设置开关与收件箱的种类列）。 */
export const KIND_LABELS: Readonly<Record<NotifyKind, string>> = Object.freeze({
  approval: '待审批 / 待回答',
  decide: '待你决定',
  verify: '待验收 / 待核对',
  problem: '失败 / 结果未知',
})

/** 未登记码的兜底类型（design §4）。 */
export const FALLBACK_KIND: NotifyKind = 'decide'

export type KindResolution =
  | { readonly notify: false }
  | { readonly notify: true; readonly kind: NotifyKind; readonly registered: boolean }

/** 本表登记过的强提醒码（只认自有键，原型链上的 `toString` 等不算）。 */
export function isRegisteredCode(code: string): code is StrongAttentionCode {
  return Object.hasOwn(KIND_OF_CODE, code)
}

/** 一个提醒码该不该通知、归哪一类；未登记的码 → `decide` + `registered: false`。 */
export function resolveKind(code: string): KindResolution {
  if ((WEAK_ATTENTION_CODES as ReadonlySet<string>).has(code)) return { notify: false }
  if (isRegisteredCode(code)) return { notify: true, kind: KIND_OF_CODE[code], registered: true }
  return { notify: true, kind: FALLBACK_KIND, registered: false }
}
