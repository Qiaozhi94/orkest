/**
 * F018：审批档 / 红线 / 本项目规则的 Remote 门面（从 `remote.ts` 拆出，守文件行数上限；语义不变）。
 */
import type { Context } from '@deepseek-ai/cordis'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'

import type { CoreGate } from './gate.ts'
import type { ApprovalRuleRow, ApprovalTier, ApprovalTrace, ApprovalTraceScope, RedLineInput, Rejection, Task } from './types.ts'

export class OrkestPolicyRemote extends TypertRemoteService {
  private readonly gate: CoreGate
  constructor(ctx: Context, config: { gate: CoreGate }) { super(ctx, 'orkestPolicy'); this.gate = config.gate }

  @Remote('setTaskApprovalTier')
  async setTaskApprovalTier(input: { taskId: string; tier: ApprovalTier }): Promise<Task | Rejection> {
    return this.gate.call(core => core.policy.setTaskApprovalTier(input.taskId, input.tier))
  }

  /** 整体替换（增删都传完整列表）；空数组 = 删光，之后不补默认。 */
  @Remote('setTaskRedLines')
  async setTaskRedLines(input: { taskId: string; redLines: readonly RedLineInput[] }): Promise<Task | Rejection> {
    return this.gate.call(core => core.policy.setTaskRedLines(input.taskId, input.redLines))
  }

  /** 本项目规则：生效的在前，已失效（派工已结算）其次，已撤销最后。 */
  @Remote('listApprovalRules')
  async listApprovalRules(input: { taskId?: string }): Promise<readonly ApprovalRuleRow[] | Rejection> { return this.gate.call(core => core.policy.listApprovalRules(input)) }

  @Remote('revokeApprovalRule')
  async revokeApprovalRule(input: { ruleId: string }): Promise<ApprovalRuleRow | Rejection> { return this.gate.call(core => core.policy.revokeApprovalRule(input.ruleId)) }

  /** 审批记录：范围为一个执行、一次派工或一个任务（三选一）。 */
  @Remote('approvalTrace')
  async approvalTrace(input: ApprovalTraceScope): Promise<ApprovalTrace | Rejection> { return this.gate.call(core => core.approvalTrace(input)) }
}
