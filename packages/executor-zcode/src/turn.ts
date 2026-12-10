/**
 * 轮次状态与单轮空闲超时（F008 FR-003 / NFR-001 / design §5「轮次」「空闲超时」）。
 *
 * - `session/send` 的回执只代表受理；轮次结束只认 `turn.completed`（→ 完成）/ `turn.failed`（→ 失败）。
 * - 本轮被判失败（隔离失效、审批形状被拒）后，`turn.completed` 不再结算为完成：会话改发 `error` + `idle`。
 * - 空闲计时只由本会话的 `session/event` 重置（遥测、`state.updated` 不算）；待应答集合非空时暂停，应答后恢复并重新计时。
 *   到期由会话回收进程组并以 `process_exit` 结算——这是超时失败，不是停止。
 */

/** 轮次的宿主面（会话的子集）。 */
export interface TurnHost {
  /** 是否有待应答请求（暂停计时）。 */
  readonly waiting: boolean
  /** 空闲到期。 */
  idleExpired(): void
}

export class TurnState {
  readonly #host: TurnHost
  readonly #idleMs: number
  #active = false
  #failure: string | undefined
  #timer: ReturnType<typeof setTimeout> | undefined
  #turn = 0

  constructor(host: TurnHost, idleMs: number) {
    this.#host = host
    this.#idleMs = idleMs
  }

  get active(): boolean {
    return this.#active
  }

  /** 本轮已被判失败的原因（结束时按失败结算）。 */
  get failure(): string | undefined {
    return this.#failure
  }

  get number(): number {
    return this.#turn
  }

  /** 起一轮（`send` 发出时）。 */
  begin(): void {
    this.#turn += 1
    this.#active = true
    this.#failure = undefined
    this.#arm()
  }

  /** 本轮判失败（只记第一条原因）。 */
  fail(reason: string): void {
    if (this.#active && this.#failure === undefined) this.#failure = reason
  }

  /** 本会话的事件到达：重置计时。 */
  touch(): void {
    if (this.#active) this.#arm()
  }

  /** 待应答集合变化：非空即暂停，清空后恢复并重新计时。 */
  waitingChanged(): void {
    if (!this.#active) return
    if (this.#host.waiting) clearTimeout(this.#timer)
    else this.#arm()
  }

  /** 轮次结束（完成 / 失败 / 进程退出）：清计时器；返回结束前是否在飞。 */
  end(): boolean {
    const was = this.#active
    this.#active = false
    clearTimeout(this.#timer)
    return was
  }

  #arm(): void {
    clearTimeout(this.#timer)
    if (this.#host.waiting) return
    this.#timer = setTimeout(() => {
      if (!this.#active || this.#host.waiting) return
      this.#host.idleExpired()
    }, this.#idleMs)
    this.#timer.unref?.()
  }
}
