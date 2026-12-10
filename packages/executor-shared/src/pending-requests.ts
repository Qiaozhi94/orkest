/**
 * 待应答的审批 / 提问请求的路由（FR-008、检视 F002-CODE-005 / F002-CODE-011）。
 *
 * 路由键是「会话 + 原生 requestId」：原生 id 只在**一个 CLI 进程内**唯一（codex 每进程
 * 自增），只按 requestId 做全局键会让后登记的请求顶掉先登记的，应答落到别的会话上。
 */

import { ExecutorServiceError } from '@qiaozhi/orkest-contracts'
import type { ApprovalResponse, InputAnswer } from '@qiaozhi/orkest-contracts'

import type { ExecutorSession } from './types.ts'

/** 一条待应答的请求。 */
export interface PendingRequest {
  readonly sessionId: string
  readonly requestId: string
  readonly session: ExecutorSession
}

/** 复合键：原生 requestId 只在会话内唯一。 */
function keyOf(sessionId: string, requestId: string): string {
  return `${sessionId}\u0000${requestId}`
}

/** 待应答请求表。 */
export class PendingRequests {
  readonly #entries = new Map<string, PendingRequest>()

  /**
   * F014 T012：该会话的**当前进程**是否有待应答请求（空闲回收的判定）。进程退出时表项不清，旧进程遗留的请求按
   * 登记时的适配器会话区分、不算——否则一次崩溃就让这个会话永远不被回收。
   */
  hasPending(sessionId: string, current: ExecutorSession): boolean {
    for (const entry of this.#entries.values()) if (entry.sessionId === sessionId && entry.session === current) return true
    return false
  }

  /** 登记一条待应答请求（审批与提问同等对待：发出去就得有人能结算）。 */
  remember(sessionId: string, requestId: string, session: ExecutorSession): void {
    this.#entries.set(keyOf(sessionId, requestId), { sessionId, requestId, session })
  }

  /** 结算后移除。 */
  settle(entry: PendingRequest): void {
    this.#entries.delete(keyOf(entry.sessionId, entry.requestId))
  }

  /** F050 FR-005：成员进程已退出，这条请求作废（移除）并返回给调用方抛出的结构化拒绝。 */
  expire(entry: PendingRequest): ExecutorServiceError {
    this.settle(entry)
    return new ExecutorServiceError({ code: 'not_deliverable', message: `审批已失效：会话 ${entry.sessionId} 的成员进程已退出，这条请求不可再应答` })
  }

  /** 会话释放：它上面的待应答请求再应答也投不出去。 */
  forgetSession(sessionId: string): void {
    for (const [key, entry] of this.#entries) {
      if (entry.sessionId === sessionId) this.#entries.delete(key)
    }
  }

  /**
   * 按应答找到唯一的待应答请求。
   *
   * 带 `sessionId` 时精确匹配；不带时只在**全局唯一**的情况下才敢推断，撞号时结构化
   * 拒绝并把候选会话列出来——猜一个就是把决定应答到别人的请求上。
   * @param response - 调用方的应答。
   */
  resolve(response: Pick<ApprovalResponse, 'requestId' | 'sessionId'>): PendingRequest {
    if (response.sessionId !== undefined) {
      const exact = this.#entries.get(keyOf(response.sessionId, response.requestId))
      if (exact !== undefined) return exact
      throw new ExecutorServiceError({
        code: 'not_deliverable',
        message: `会话 ${response.sessionId} 上没有待应答的请求 ${response.requestId}（可能已应答或已超时）`,
      })
    }
    const matches = [...this.#entries.values()].filter(entry => entry.requestId === response.requestId)
    const only = matches[0]
    if (matches.length === 1 && only !== undefined) return only
    if (matches.length === 0) {
      throw new ExecutorServiceError({
        code: 'not_deliverable',
        message: `没有待应答的请求：${response.requestId}（可能已应答或已超时）`,
      })
    }
    throw new ExecutorServiceError({
      code: 'not_deliverable',
      message: `requestId ${response.requestId} 在 ${String(matches.length)} 个会话上同时待应答：请带上 sessionId 再应答（原生 id 每进程自增，跨会话不唯一）`,
      details: { sessionIds: matches.map(entry => entry.sessionId) },
    })
  }
}

/**
 * 回送对提问的作答（F008 IR-003）：与审批同一张路由表、同一套撞号规则；会话不支持作答即 `unsupported`
 * （不支持作答的执行器根本不登记可应答提问，到这里多半是调用方拿错了 requestId，但仍按不支持如实拒绝）。
 */
export async function deliverInputAnswer(pending: PendingRequests, answer: InputAnswer): Promise<void> {
  const entry = pending.resolve(answer)
  if (entry.session.answerInput === undefined) {
    throw new ExecutorServiceError({ code: 'unsupported', message: `${entry.session.executorId} 不支持回答提问：适配器没有作答入口`, details: { executorId: entry.session.executorId } })
  }
  await entry.session.answerInput(answer)
  pending.settle(entry)
}
