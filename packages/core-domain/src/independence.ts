/**
 * F004 T007 — 验证派工的独立性判定（spec FR-005 / DR-003；design §4）。
 *
 * 判据是「上下文是否隔离」（ADR-0008 §4），不是模型是否不同：扩大覆盖 → degraded（无论组合）；隔离且组合相同 → correlated；
 * 隔离且组合不同 → independent。只收窄不降级。结论只证明「Core 没有把实现过程下发给验证者」，验收含义由 F016 决定。
 */
import type { Independence, IndependenceVerdict } from './model.ts'

export interface IndependenceFacts {
  /**
   * 检视会话与实现者隔离：首轮冷启动，或开发轨专职检视会话续接且该会话历史上从未承载过非 `verify`/非 `session_summary` 派工（F062）。
   */
  readonly newSession: boolean
  readonly newParticipant: boolean
  readonly sameCombo: boolean
  readonly expanded: boolean
}

export function classifyIndependence(facts: IndependenceFacts): IndependenceVerdict {
  // 没有隔离只可能是实现缺陷（交付时的不变量会先把它拦成 verify_session_reuse）；防御性地不给出「成立」的结论。
  if (facts.expanded || !facts.newSession || !facts.newParticipant) return 'degraded'
  return facts.sameCombo ? 'correlated' : 'independent'
}

export function independenceOf(facts: IndependenceFacts & { readonly subjectDispatchId: string }): Independence {
  const { newSession, newParticipant, sameCombo, expanded, subjectDispatchId } = facts
  return { verdict: classifyIndependence(facts), newSession, newParticipant, sameCombo, expanded, subjectDispatchId }
}
