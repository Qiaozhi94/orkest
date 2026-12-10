/**
 * F018 T022 — 审批请求到达时的登记与自动应答（spec FR-001 / FR-002 / NFR-001 / NFR-002；design §5.1 / §5.2 / §5.8）。
 *
 * 由事件绑定在**处理该事件的同一个队列任务里**调用：登记待答账本 → 读任务档、红线与本项目规则 → `decideApproval`
 * → 结果为 `allow` 即直接调队列内原语回送（依据写进 operation intent）；`ask` 则留在账本里等人，记下来问原因。
 * 档位、规则、红线每次都现读存储：改了下一次判定即生效（FR-010）。
 *
 * 宿主工具（`mcp__orkest__` / `orkest_` 前缀，及 Codex 不带前缀的 `handoff`；与留痕派生同一判定 `isHostTool`）在适配器层先于审批分流，策略层不应看到它们；万一来了，记协议错误、
 * 不判定、不应答（design §5.8）——否则自动档会替 `handoff` 回送允许，推荐不生成也不报错。
 */
import type { ApprovalSubject, ExecutorEvent } from '@qiaozhi/orkest-contracts'
import { DEFAULT_RED_LINES, approvalOperationIdOf, decideApproval, taskRedLines } from '@qiaozhi/orkest-core-domain'
import type { ApprovalBasis, ApprovalDecision, ApprovalDecisionBasis, ExecutionRef } from '@qiaozhi/orkest-core-domain'

import { scopeRootOf, taskOfExecution, tierOfExecution, workspaceOfExecution } from './approval-effects.ts'
import type { ApprovalLedger } from './approval-ledger.ts'
import { isHostTool } from './approval-trace.ts'
import { answerApprovalInQueue } from './control.ts'
import type { DispatchDeps } from './dispatch-types.ts'

/** `answered` 已回送（自动应答，或重投时查到已结算）；`waiting` 等人；`protocol` 宿主工具误入策略层。 */
export type IntakeOutcome = 'answered' | 'waiting' | 'protocol'

type ApprovalRequestEvent = Extract<ExecutorEvent, { kind: 'approval_request' }>

/** 判定依据 → operation intent 的 `basis`（自动档记档名，规则记逐段命中的规则 id）。 */
function basisOf(basis: ApprovalDecisionBasis): ApprovalBasis {
  if (basis.kind === 'tier_auto') return { kind: 'tier_auto', ref: 'auto' }
  if (basis.kind === 'dispatch_grant') return { kind: 'dispatch_grant', ...(basis.ref === undefined ? {} : { ref: basis.ref }) }
  return { kind: 'rule', ...(basis.rule_ids === undefined ? {} : { rule_ids: [...basis.rule_ids] }) }
}

/** 现读任务档、红线（独立 Room 用全局默认）与本项目规则，判定一次。判定函数自身出错按「无法判定」等人，不放行。 */
async function decide(deps: DispatchDeps, exec: ExecutionRef, subject: ApprovalSubject | undefined): Promise<ApprovalDecision> {
  const task = taskOfExecution(deps, exec)
  const scopeRoot = await scopeRootOf(deps, exec)
  try {
    return decideApproval({
      subject, tier: tierOfExecution(deps, exec), redLines: task === undefined ? DEFAULT_RED_LINES : taskRedLines(task),
      rules: deps.store.list('approval_rules').filter(r => r.scope_root === scopeRoot), dispatchId: exec.dispatch_id, workspace: workspaceOfExecution(deps, exec),
    })
  } catch (error) {
    console.error(`[orkest] 审批判定出错（执行 ${exec.execution_id}），按无法判定等人应答`, error)
    return { decision: 'ask', reason: 'unparseable' }
  }
}

export async function intakeApprovalRequest(deps: DispatchDeps, ledger: ApprovalLedger, exec: ExecutionRef, event: ApprovalRequestEvent): Promise<IntakeOutcome> {
  const { subject, requestId } = event
  if (subject !== undefined && isHostTool(subject.tool)) {
    console.error(`[orkest] 协议错误：宿主工具 ${subject.tool} 的调用以审批请求到达（执行 ${exec.execution_id}，请求 ${requestId}）——适配器应在审批层之前分流，不判定、不应答`)
    return 'protocol'
  }
  // 事件重投（处理失败后按旧游标重订阅）：已结算的不再登记，其余照常登记（失败 / 未结算的仍算待答）。
  if (deps.operations.get(approvalOperationIdOf(exec.execution_id, requestId))?.state === 'settled') return 'answered'
  ledger.add({
    executionId: exec.execution_id, dispatchId: exec.dispatch_id, sessionId: exec.executor_session_id, requestId, receivedAt: deps.now(),
    ...(subject === undefined ? {} : { subject }),
  })
  const verdict = await decide(deps, exec, subject)
  if (verdict.decision === 'ask') {
    ledger.markAsk(exec.execution_id, requestId, { reason: verdict.reason, ...(verdict.red_line_id === undefined ? {} : { red_line_id: verdict.red_line_id }) })
    return 'waiting'
  }
  const answered = await answerApprovalInQueue(deps, ledger, { executionId: exec.execution_id, requestId, decision: 'allow', basis: basisOf(verdict.basis) })
  // 自动应答被拒（执行器离线 / 不支持转交 / 回送失败）：留在账本里出卡，由人处理。
  return answered.ok ? 'answered' : 'waiting'
}
