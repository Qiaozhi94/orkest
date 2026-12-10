/**
 * 合流的变化流（`changes()` 与 F014 `watchRuntime` 共用）：先立即产出一次，之后每个合流窗口里的变化产出一次；`enders` 让 Core 关闭时结束所有挂着的迭代
 * （BUG-20261007001：只退订不唤醒，消费方会永远等下去）。
 */

export type ChangeSubscribe = (listener: () => void) => () => void

/**
 * @param sources - 变化来源（任一来源变化都产出）。
 * @param coalesceMs - 合流窗口（毫秒）。
 * @param enders - Core 关闭时逐个调用（调用后迭代结束）。
 */
export function coalescedChanges(sources: readonly ChangeSubscribe[], coalesceMs: number, enders: Set<() => void>): AsyncIterable<void> {
  return {
    [Symbol.asyncIterator]() {
      let pending = true
      let ended = false
      let wake: (() => void) | undefined
      let timer: ReturnType<typeof setTimeout> | undefined
      const onChange = (): void => {
        if (timer !== undefined) return
        timer = setTimeout(() => { timer = undefined; pending = true; wake?.() }, coalesceMs)
      }
      const unsubs = sources.map(subscribe => subscribe(onChange))
      const end = (): void => {
        ended = true
        if (timer !== undefined) clearTimeout(timer)
        for (const u of unsubs.splice(0)) u()
        enders.delete(end)
        wake?.()
      }
      enders.add(end)
      return {
        async next(): Promise<IteratorResult<void>> {
          while (!pending && !ended) await new Promise<void>(resolve => { wake = resolve })
          if (ended) return { value: undefined, done: true }
          pending = false
          return { value: undefined, done: false }
        },
        async return(): Promise<IteratorResult<void>> { end(); return { value: undefined, done: true } },
      }
    },
  }
}

/**
 * F044 IR-001：内存状态（审批 / 提问待答账本）的变化信号——账本不经存储，`core.changes()` 看不到它的增删，
 * 收件箱流把它与存储变化一起合流（`coalescedChanges` 的来源之一）。监听器抛错不影响账本本身的写入。
 */
export class ChangeSignal {
  readonly #listeners = new Set<() => void>()

  /** 订阅变化；返回退订函数（形如 `ChangeSubscribe`）。 */
  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener)
    return () => { this.#listeners.delete(listener) }
  }

  notify(): void {
    for (const l of this.#listeners) {
      try { l() } catch (error) { console.error('[orkest] 待答账本变化监听器失败', error) }
    }
  }
}
