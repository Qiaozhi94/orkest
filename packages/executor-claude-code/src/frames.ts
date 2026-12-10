/**
 * 一帧原生消息 → 统一事件 + 状态效果（FR-004）。
 *
 * 分三层，各管一件事，测试可以分别打靶：
 * - `mapping.ts`：帧 → `ExecutorEvent` 草稿（纯函数，不含状态）；
 * - 本文件：帧 → 统一事件 + 会话状态效果（session_id / 轮次结束 / 审批挂起）；
 * - `session.ts`：持有状态机与对外方法。
 */

import type { ExecutorEventDraft } from '@qiaozhi/orkest-contracts'

import { mapClaudeFrame } from './mapping.ts'
import type { LastAssistantUsage, MapContext } from './mapping.ts'
import type { ClaudeFrame } from './types.ts'

/** 会话层交给帧处理器的效果回调。 */
export interface FrameEffects {
  /** 发一个统一事件（会话层负责打 `at` / `elapsedMs`）。 */
  emit(draft: ExecutorEventDraft): void
  /** CLI 报出的会话 id（`sessionRef` 的唯一来源）。 */
  observeSessionId(sessionId: string): void
  /** 一轮结束；`aborted` 由 `terminal_reason` 或「已请求停止」推导。 */
  turnEnded(aborted: boolean): void
  /** 反向审批请求挂起（requestId → 工具入参，allow 应答要原样带回）。 */
  approvalPending(requestId: string, input: unknown): void
}

/** 会话层持有、跨帧保留的本轮状态（一轮的 `result` 到达即清零）。 */
export interface TurnLimitState {
  rateLimitRejected: boolean
  /** F014 T007：rejected 事件的重置时刻（秒，CLI 原值）与限额类型；结果帧之后清零。 */
  rateLimitResetsAt?: number
  rateLimitType?: string
  /** F014-CODE-001：本轮最后一条主线 assistant 帧的用量；结果帧之后清零。 */
  lastAssistant?: LastAssistantUsage
}

/** 停止语义的判据：CLI 的终态串，或调用方已经请求过停止。 */
function isAborted(frame: ClaudeFrame): boolean {
  return /abort|interrupt/i.test(frame.terminal_reason ?? frame.stop_reason ?? '')
}

/**
 * 处理一帧：映射成事件 + 施加状态效果。`workspace` 是进程的工作目录，进审批摘要的 cwd（F018）。
 *
 * **停止时状态效果先于事件草稿**（检视 F002-CODE-008）：消费方的会话映射器在第一个
 * 终态那一刻就关轮，`error` 先到会让「用户主动停止」在 dsh 日志里被永久记成故障。
 * 停止的权威终态是 `status:stopped`，所以它排在前面；非停止的失败轮反过来——
 * `error` 先到，随后的 `idle` 落在已闭合的轮上，自然是 no-op。
 */
export function handleClaudeFrame(frame: ClaudeFrame, effects: FrameEffects, turn: TurnLimitState = { rateLimitRejected: false }, workspace?: string): void {
  if (typeof frame.session_id === 'string' && frame.session_id.length > 0) {
    effects.observeSessionId(frame.session_id)
  }
  const aborted = frame.type === 'result' && isAborted(frame)
  if (aborted) effects.turnEnded(true)

  // BUG-20261004008：记住本轮是否被额度挡下（`rate_limit_event` 帧本身仍按原样透传为 raw）。
  if (frame.type === 'rate_limit_event' && frame.rate_limit_info?.status === 'rejected') {
    turn.rateLimitRejected = true
    if (typeof frame.rate_limit_info.resetsAt === 'number') turn.rateLimitResetsAt = frame.rate_limit_info.resetsAt
    if (typeof frame.rate_limit_info.rateLimitType === 'string') turn.rateLimitType = frame.rate_limit_info.rateLimitType
  }
  if (frame.type === 'assistant' && frame.parent_tool_use_id == null && frame.message?.usage !== undefined) {
    turn.lastAssistant = { usage: frame.message.usage, ...(frame.message.model === undefined ? {} : { model: frame.message.model }) }
  }
  const ctx: MapContext = {
    rateLimitRejected: turn.rateLimitRejected,
    ...(turn.lastAssistant === undefined ? {} : { lastAssistant: turn.lastAssistant }),
    ...(turn.rateLimitResetsAt === undefined ? {} : { rateLimitResetsAt: turn.rateLimitResetsAt }),
    ...(turn.rateLimitType === undefined ? {} : { rateLimitType: turn.rateLimitType }),
    ...(workspace === undefined ? {} : { workspace }),
  }
  for (const draft of mapClaudeFrame(frame, ctx)) effects.emit(draft)

  if (frame.type === 'result') {
    turn.rateLimitRejected = false
    delete turn.rateLimitResetsAt
    delete turn.rateLimitType
    delete turn.lastAssistant
    if (!aborted) effects.turnEnded(false)
    return
  }
  if (frame.type === 'control_request' && frame.request?.subtype === 'can_use_tool') {
    effects.approvalPending(frame.request_id ?? '', frame.request.input ?? {})
  }
}
