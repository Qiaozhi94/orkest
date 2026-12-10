/**
 * stop 的升级时限。
 *
 * app-server 应答了 `turn/interrupt` 却一直不给 `turn/completed`（或 interrupt 本身挂住）时，执行永久
 * running——Core 的陈旧扫描遇会话存活即跳过，只能由适配器结束进程。不做空闲看门狗：审批等待期同样没有
 * 通知，按空闲时长结束会误杀。
 */

/** 默认升级时限（interrupt 应答预算 2s + 竞态重试 3s 之外再留余量）。 */
export const STOP_ESCALATION_MS = 10_000

export class StopEscalation {
  readonly #ms: number
  readonly #fire: (turnId: string, ms: number) => void
  #timer: ReturnType<typeof setTimeout> | undefined
  #turnId: string | undefined

  /**
   * @param ms - 时限。
   * @param fire - 到时回调；轮次是否仍是起算时那一轮由回调自己判（轮次 id 唯一，已结束的轮次不会误伤后来的）。
   */
  constructor(ms: number, fire: (turnId: string, ms: number) => void) {
    this.#ms = ms
    this.#fire = fire
  }

  /** 为这一轮起算（同一轮已在计时则不重置：连点 stop 不得把时限无限推后）。 */
  arm(turnId: string): void {
    if (this.#timer !== undefined && this.#turnId === turnId) return
    clearTimeout(this.#timer)
    this.#turnId = turnId
    this.#timer = setTimeout(() => {
      this.#timer = undefined
      this.#fire(turnId, this.#ms)
    }, this.#ms)
    // 轮次按时结束时计时器不必撤销，但不能让它拖住宿主进程退出。
    this.#timer.unref?.()
  }

  disarm(): void {
    clearTimeout(this.#timer)
    this.#timer = undefined
  }
}
