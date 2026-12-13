/**
 * 统一事件 → 执行状态机的转移（纯函数，从 `binding.ts` 拆出）。
 * @module @qiaozhi/orkest-core-service/binding-transition
 */
import { isFailureClass } from '@qiaozhi/orkest-contracts'
import type { ExecutorEvent, FailureClass } from '@qiaozhi/orkest-contracts'
import type { ExecutionEvent, ObservedState } from '@qiaozhi/orkest-core-domain'

export const VISIBLE: ReadonlySet<ExecutorEvent['kind']> = new Set(['text', 'thinking', 'tool_use', 'tool_result', 'input_request'])

/** F014 T009：额度失败时执行器报告的重置时刻与范围（随结算写进派工）。 */
export type LimitReset = { readonly resetsAt: number; readonly limitScope?: 'account' | 'combo' }
export type Step = { event: ExecutionEvent; failure?: FailureClass; limit?: LimitReset; detail?: string }

/**
 * 统一事件 → 领域转移事件（以及失败分类）；不引起转移的事件返回 undefined。审批请求不经这里（先登记、判定，见 `apply`）。
 * 观测态由两本账派生（F008 spec §5）：审批非空 → `waiting_approval`；否则作答非空 → `waiting_input`；都空才回 `running`。
 * @param pendingApprovals - 该执行在审批待答账本里的项数：非空时 `running` 不结束等待审批（F018 T020）。
 * @param pendingInputs - 该执行在待作答账本里的项数（F008）。
 */
export function transitionFor(event: ExecutorEvent, current: ObservedState, pendingApprovals: number, pendingInputs = 0): Step | undefined {
  if (VISIBLE.has(event.kind)) return current === 'starting' ? { event: { type: 'first_visible_event' } } : undefined
  switch (event.kind) {
    case 'turn_completed': return { event: { type: 'turn_completed' } }
    case 'error': {
      const failure = isFailureClass(event.code) ? event.code : 'protocol'
      const limit = failure === 'rate_limited' && event.resetsAt !== undefined ? { resetsAt: event.resetsAt, ...(event.limitScope === undefined ? {} : { limitScope: event.limitScope }) } : undefined
      const detail = blockedToolDetail(event.message)
      return { event: { type: 'turn_failed' }, failure, ...(detail === undefined ? {} : { detail }), ...(limit === undefined ? {} : { limit }) }
    }
    case 'status':
      if (event.state === 'running') {
        if (current === 'waiting_approval') return pendingApprovals > 0 ? undefined : pendingInputs > 0 ? { event: { type: 'input_requested' } } : { event: { type: 'approval_answered' } }
        if (current === 'waiting_input') return pendingInputs > 0 ? undefined : { event: { type: 'input_answered' } }
        return current === 'starting' ? { event: { type: 'first_visible_event' } } : undefined
      }
      if (event.state === 'awaiting_approval') return { event: { type: 'approval_requested' } }
      // 审批优先：仍有待审批时不转 waiting_input（答完审批由 running / awaiting_input 再转入）；账本空（只读提问）不转。
      if (event.state === 'awaiting_input') return current === 'waiting_input' || pendingApprovals > 0 || pendingInputs === 0 ? undefined : { event: { type: 'input_requested' } }
      if (event.state === 'stopped') return { event: { type: 'turn_stopped' } }
      if (event.state === 'exited') return { event: { type: 'turn_failed' }, failure: 'process_exit' }
      return undefined
    default: return undefined
  }
}

/** F014 T009：只有额度失败才把执行器报告的重置时刻与范围写进派工。 */
export function limitFieldsOf(code: string | undefined, limit: LimitReset | undefined): { failure_resets_at?: number; failure_limit_scope?: 'account' | 'combo' } {
  if (code !== 'rate_limited' || limit === undefined) return {}
  return { failure_resets_at: limit.resetsAt, ...(limit.limitScope === undefined ? {} : { failure_limit_scope: limit.limitScope }) }
}

/** Only forward the bounded name from known agy tool-block diagnostics. */
export function blockedToolDetail(message: string | undefined): string | undefined {
  const match = /^agy 成员调用了(子代理工具|定时 \/ 后台任务工具|未登记的工具) ([A-Za-z0-9_.-]{1,100})/u.exec(message ?? '')
  return match === null ? undefined : `agy 已拦截${match[1]} ${match[2]}`
}
