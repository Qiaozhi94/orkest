/**
 * BUG-20261007002 — 单条审批请求的结算事实：谁、按什么依据答的。界面据此把 Core 自动应答（自动档 / 项目规则 / 本次派工授权）
 * 显示成一行「放行 · 依据：…」，不再画成一张「已应答」的审批卡（F018 spec US-001 场景 1、FR-001）。
 *
 * - 只读 approval operation（`approvalOperationIdOf(executionId, requestId)`）：没有记录 → `approval_not_settled`。
 * - 规则依据把 `rule_ids` 解析成 `工具(模式)` 文本；预置只读包写「预置只读命令」；规则已被删 / 读不到就原样给 id。
 */
import { approvalIntentFacts, approvalOperationIdOf, PRESET_READ_ONLY_REF } from '@qiaozhi/orkest-core-domain'
import type { ApprovalBasis, ApprovalSubject } from '@qiaozhi/orkest-core-domain'

import type { DispatchDeps, Rejection } from './dispatch-types.ts'
import { reject } from './rejection.ts'

export interface ApprovalSettlementInput {
  readonly executionId: string
  readonly requestId: string
}

export interface ApprovalSettlement {
  readonly ok: true
  /** 回送的决定；回送还没结束时取意图里的决定。 */
  readonly decision: 'allow' | 'deny'
  readonly basis: ApprovalBasis
  /** Core 自动应答（自动档 / 规则 / 本次派工授权），不是人工或批量。 */
  readonly auto: boolean
  /** `rule` 依据逐段命中的规则文本（`Bash(install *)`、「预置只读命令」）。 */
  readonly rules?: readonly string[]
  /** 应答时记下的调用摘要（旧记录没有）。 */
  readonly subject?: ApprovalSubject
}

const AUTO_KINDS = new Set<string>(['tier_auto', 'rule', 'dispatch_grant'])

export function approvalSettlementOf(deps: Pick<DispatchDeps, 'store' | 'operations'>, input: ApprovalSettlementInput): ApprovalSettlement | Rejection {
  if (typeof input?.executionId !== 'string' || typeof input.requestId !== 'string') return reject('invalid_input', '需要 executionId 与 requestId')
  const op = deps.operations.get(approvalOperationIdOf(input.executionId, input.requestId))
  if (op === undefined) return reject('approval_not_settled', '这条审批请求还没有应答记录')
  const facts = approvalIntentFacts(op.intent)
  const raw = op.state === 'settled' ? op.outcome : (op.intent as { decision?: unknown } | undefined)?.decision
  const rules = facts.basis.kind === 'rule' ? (facts.basis.rule_ids ?? []).map(id => ruleText(deps, id)) : undefined
  return {
    ok: true, decision: raw === 'deny' ? 'deny' : 'allow', basis: facts.basis, auto: AUTO_KINDS.has(facts.basis.kind),
    ...(rules === undefined ? {} : { rules }), ...(facts.subject === undefined ? {} : { subject: facts.subject }),
  }
}

function ruleText(deps: Pick<DispatchDeps, 'store'>, id: string): string {
  if (id === PRESET_READ_ONLY_REF) return '预置只读命令'
  const rule = deps.store.get('approval_rules', id)
  return rule === undefined ? id : `${rule.tool}(${rule.pattern})`
}
