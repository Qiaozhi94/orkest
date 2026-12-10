/**
 * 推荐派工的结果（F005 FR-005 / DR-001；design §3 / §5、DQ-018）：用户动作 → 派工状态 + `recommendation_outcome`，
 * 或结构化拒绝（推荐保持 proposed）。状态转移本身仍只由 `transitionDispatch` 决定（唯一实现点）。
 */

import type { RecommendationOutcome } from './f005-records.ts'
import type { DispatchState } from './model.ts'
import { transitionDispatch } from './state-machine.ts'

export type RecommendationAction =
  | { readonly type: 'confirm'; readonly modified: boolean }
  | { readonly type: 'reject' }
  | { readonly type: 'expire' }
  /** 确认时重新校验不通过（`validateConfirm` 的规则码）。 */
  | { readonly type: 'precondition_changed'; readonly rule: string }
  /** 目标成员在飞（F003 FR-011 的在飞定义，复用 F003 的码，DOC-074）。 */
  | { readonly type: 'member_in_flight' }

export type RecommendationResult =
  | { readonly ok: true; readonly next: { readonly state: DispatchState; readonly recommendation_outcome: RecommendationOutcome } }
  | { readonly ok: false; readonly rejection: { readonly code: 'not_proposed' | 'precondition_changed' | 'member_in_flight'; readonly rule?: string } }

export function recommendationTransition(current: DispatchState, action: RecommendationAction): RecommendationResult {
  if (current !== 'proposed') return { ok: false, rejection: { code: 'not_proposed' } }
  if (action.type === 'precondition_changed') return { ok: false, rejection: { code: 'precondition_changed', rule: action.rule } }
  if (action.type === 'member_in_flight') return { ok: false, rejection: { code: 'member_in_flight' } }
  const step = transitionDispatch({ state: current }, { type: action.type })
  if (!step.ok) return { ok: false, rejection: { code: 'not_proposed' } }
  const outcome: RecommendationOutcome = action.type === 'confirm' ? (action.modified ? 'accepted_modified' : 'accepted_as_is') : action.type === 'reject' ? 'rejected' : 'expired'
  return { ok: true, next: { state: step.next.state, recommendation_outcome: outcome } }
}
