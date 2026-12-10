/**
 * 合并节拍：`fire()` 让版本号加一并叫醒所有等待者；等待方只关心「自上次看过之后变没变」，多次 fire 合并成一次。
 * 收件箱流用它把「本 domain 变化」「Attention 变化」「在场 / 渠道状态变化」汇成一条节拍。
 */
export class Pulse {
  #version = 0
  #waiters = new Set<() => void>()

  get version(): number { return this.#version }

  fire(): void {
    this.#version += 1
    const waiters = [...this.#waiters]
    this.#waiters.clear()
    for (const wake of waiters) wake()
  }

  /** 等到版本号不再是 `seen`；`signal` 取消即返回 false（不留挂着的等待者）。 */
  async wait(seen: number, signal: AbortSignal): Promise<boolean> {
    if (signal.aborted) return false
    if (this.#version !== seen) return true
    let wake: (() => void) | undefined
    let onAbort: (() => void) | undefined
    try {
      return await new Promise<boolean>(resolve => {
        wake = () => { resolve(true) }
        onAbort = () => { resolve(false) }
        this.#waiters.add(wake)
        signal.addEventListener('abort', onAbort, { once: true })
      })
    } finally {
      if (wake !== undefined) this.#waiters.delete(wake)
      if (onAbort !== undefined) signal.removeEventListener('abort', onAbort)
    }
  }
}
