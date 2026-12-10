/**
 * stop 的升级时限。
 *
 * CLI 不理 interrupt 时轮次永远等不到 result，执行永久 running——Core 的陈旧扫描遇会话存活即跳过，
 * 只能由适配器结束进程。实测 interrupt 到 `aborted_streaming` 在 1s 内，默认时限留足余量。
 * 不做空闲看门狗：审批等待期同样没有帧，按空闲时长结束会误杀。
 */

/** 默认升级时限。 */
export const STOP_ESCALATION_MS = 10_000

export class StopEscalation {
  readonly #ms: number
  readonly #fire: (ms: number) => void
  #timer: ReturnType<typeof setTimeout> | undefined

  constructor(ms: number, fire: (ms: number) => void) {
    this.#ms = ms
    this.#fire = fire
  }

  /** 起算（已在计时则不重置：连点 stop 不得把时限无限推后）。 */
  arm(): void {
    if (this.#timer !== undefined) return
    this.#timer = setTimeout(() => {
      this.#timer = undefined
      this.#fire(this.#ms)
    }, this.#ms)
  }

  disarm(): void {
    clearTimeout(this.#timer)
    this.#timer = undefined
  }
}
