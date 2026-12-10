/**
 * F018 T029 — 单张审批卡的只读信息（spec FR-005 / UX-002；design §5.1）：来问原因、命中的红线、调用摘要、「记住」候选与任务当前档，
 * 以及界面应隐藏的两个选项。数据只取自待答账本（来问原因由 `approval-intake` 判定时记下）与现读的任务 / 规则，不重新判定。
 *
 * - 在串行队列里读：与事件绑定同队列，判定（登记 → `decideApproval` → 记下原因）整段做完才会轮到这里，读不到判定一半的账本。
 * - 请求已有应答记录（approval operation：人工 / 自动 / 批量 / 重启作废）→ `approval_settled`；界面据此收卡。
 * - 账本与应答记录里都没有 → `approval_not_pending`：可能只是 Core 还没消费到界面先看见的请求（事件积压），
 *   界面继续核对、不据此收卡（F018-CODE-009）。
 * - 显隐与 `invalidActionOf` 同一口径：严格档不给派工授权；不属于任务、已是自动档、红线卡与摘要缺失卡不给升档。
 */
import { approvalOperationIdOf, DEFAULT_RED_LINES, rememberCandidatesOf, taskRedLines } from '@qiaozhi/orkest-core-domain'
import type { ApprovalAskReason, ApprovalSubject, ApprovalTier } from '@qiaozhi/orkest-core-domain'

import { NO_UPGRADE_REASONS, scopeRootOf, taskOfExecution, tierOfExecution } from './approval-effects.ts'
import type { ApprovalLedger } from './approval-ledger.ts'
import type { DispatchDeps, Rejection } from './dispatch-types.ts'
import { reject } from './rejection.ts'

export interface ApprovalCardInfoInput {
  readonly executionId: string
  readonly requestId: string
}

/** 来问原因：判定结论；`unknown` = 账本里没有判定结论（自动应答被执行器拒收后留下的卡）。 */
export type ApprovalCardAskReason = ApprovalAskReason | 'unknown'

export interface ApprovalCardInfo {
  readonly ok: true
  readonly askReason: ApprovalCardAskReason
  readonly redLineId?: string
  /** 红线的显示名（红线已被删掉时缺省，界面退回显示 id）。 */
  readonly redLineLabel?: string
  readonly subject?: ApprovalSubject
  /** 「记住此规则（本项目）」的候选（按段，最多 5 条；从不给整个工具）；空 = 没有可记住的规则。 */
  readonly rememberCandidates: readonly { readonly tool: string; readonly pattern: string }[]
  /** 任务当前档（独立 Room 为全局默认）。 */
  readonly tier: ApprovalTier
  /** 不显示「总是允许（本次派工）」。 */
  readonly hideGrantDispatch: boolean
  /** 不显示「允许，并把本任务切到自动档」。 */
  readonly hideUpgrade: boolean
}

export async function approvalCardInfoOf(deps: DispatchDeps, ledger: ApprovalLedger, input: ApprovalCardInfoInput): Promise<ApprovalCardInfo | Rejection> {
  const exec = typeof input.executionId === 'string' ? deps.store.get('executions', input.executionId) : undefined
  if (exec === undefined) return reject('execution_unknown', `执行不存在：${String(input.executionId)}`)
  const pending = ledger.get(exec.execution_id, String(input.requestId))
  if (pending === undefined || pending.sessionId !== exec.executor_session_id) {
    if (deps.operations.get(approvalOperationIdOf(exec.execution_id, String(input.requestId))) !== undefined) return reject('approval_settled', '该请求已被应答（或已作废）')
    return reject('approval_not_pending', '这次执行此刻没有这条待应答的审批（可能还没登记，或已过期）')
  }
  const task = taskOfExecution(deps, exec)
  const tier = tierOfExecution(deps, exec)
  const askReason: ApprovalCardAskReason = pending.ask?.reason ?? 'unknown'
  const redLineId = pending.ask?.red_line_id
  const redLineLabel = redLineId === undefined ? undefined : (task === undefined ? DEFAULT_RED_LINES : taskRedLines(task)).find(l => l.id === redLineId)?.label
  const scopeRoot = await scopeRootOf(deps, exec)
  const rules = deps.store.list('approval_rules').filter(r => r.scope_root === scopeRoot)
  const subject = pending.subject
  return {
    ok: true, askReason,
    ...(redLineId === undefined ? {} : { redLineId }), ...(redLineLabel === undefined ? {} : { redLineLabel }),
    ...(subject === undefined ? {} : { subject }),
    rememberCandidates: subject === undefined ? [] : rememberCandidatesOf(subject, { rules, dispatchId: exec.dispatch_id }),
    tier,
    hideGrantDispatch: tier === 'strict',
    hideUpgrade: task === undefined || tier === 'auto' || NO_UPGRADE_REASONS.has(askReason),
  }
}
