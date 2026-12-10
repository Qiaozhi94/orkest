/**
 * claude 控制通道：`control_request` / `control_response` 的 request_id 配对（FR-003）。
 *
 * 只有 `initialize` 需要等待应答（握手预算）；`interrupt` 是**发而不等**——停止的终态由随后的
 * `result{terminal_reason:"aborted_streaming"}` 给出，等回执只会多一处能挂住调用方的等待。
 * 不匹配任何待处理请求的 `control_response` 交给调用方落 `raw`：不丢信息，也不算协议错误。
 */

import type { ClaudeFrame } from './types.ts'

interface PendingControl {
  readonly resolve: (payload: unknown) => void
  readonly reject: (error: Error) => void
  readonly timer: ReturnType<typeof setTimeout>
}

/** 控制通道的注入面。 */
export interface ControlChannelOptions {
  /** 写一帧进 stdin（由会话层提供，内含「进程已退出」的检查）。 */
  write(payload: Record<string, unknown>): void
  /** 收到没有待处理登记的 `control_response`。 */
  onUnmatched(frame: ClaudeFrame): void
}

/** 控制请求 / 应答的配对器。 */
export class ControlChannel {
  readonly #options: ControlChannelOptions
  readonly #pending = new Map<string, PendingControl>()
  #seq = 0

  constructor(options: ControlChannelOptions) {
    this.#options = options
  }

  /** 发一个 `control_request` 并等它的应答。 */
  request(subtype: string, extra: Record<string, unknown>, timeoutMs: number): Promise<unknown> {
    const requestId = this.#nextId(subtype)
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(requestId)
        reject(new Error(`claude ${subtype}：超过 ${timeoutMs}ms 未收到 control_response`))
      }, timeoutMs)
      this.#pending.set(requestId, { resolve, reject, timer })
      try {
        this.#options.write({ type: 'control_request', request_id: requestId, request: { subtype, ...extra } })
      } catch (error) {
        clearTimeout(timer)
        this.#pending.delete(requestId)
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }

  /** 发一个不等应答的 `control_request`（`interrupt`）。 */
  send(subtype: string, extra: Record<string, unknown> = {}): string {
    const requestId = this.#nextId(subtype)
    this.#options.write({ type: 'control_request', request_id: requestId, request: { subtype, ...extra } })
    return requestId
  }

  /** 消化一个 `control_response`；命中待处理请求返回 true。 */
  handle(frame: ClaudeFrame): boolean {
    const requestId = frame.response?.request_id
    if (requestId === undefined) return false
    const pending = this.#pending.get(requestId)
    if (pending === undefined) {
      this.#options.onUnmatched(frame)
      return true
    }
    clearTimeout(pending.timer)
    this.#pending.delete(requestId)
    if (frame.response?.subtype === 'success') pending.resolve(frame.response.response)
    else pending.reject(new Error(`claude control_response ${frame.response?.subtype ?? 'error'}`))
    return true
  }

  /** 进程退出 / 释放时结算所有等待中的请求（绝不留下悬挂的 Promise）。 */
  fail(error: Error): void {
    for (const pending of this.#pending.values()) {
      clearTimeout(pending.timer)
      pending.reject(error)
    }
    this.#pending.clear()
  }

  get pending(): number {
    return this.#pending.size
  }

  #nextId(subtype: string): string {
    this.#seq += 1
    return `orkest-${subtype}-${this.#seq}`
  }
}
