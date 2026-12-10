/**
 * 单消费者的事件通道：把「适配器随时发射」与「共享层稍后开始迭代」解耦。
 *
 * 为什么必须有它：`open()` 在返回之前就会发出 `status: starting/ready`（这是首响分段的要求），
 * 而消费方（共享层的 Agent face）要等 `open()` 返回后才开始迭代 `events`。没有缓冲就会丢事件，
 * 首响分段随之失真。
 *
 * 边界：这里缓冲的是**事件**（事实的记录，必须不丢），不是**待投递消息**——spec §5 不变量 5
 * 禁止的是后者（`steer` 立即投递或立即拒绝）。
 */
export class EventChannel<T> implements AsyncIterable<T> {
  #queue: T[] = []
  #waiters: ((result: IteratorResult<T>) => void)[] = []
  #closed = false

  /** 入队或直接交给正在等待的迭代器。 */
  push(value: T): void {
    if (this.#closed) return
    const waiter = this.#waiters.shift()
    if (waiter !== undefined) waiter({ value, done: false })
    else this.#queue.push(value)
  }

  /** 已缓冲但尚未被消费的事件数（诊断用）。 */
  get pending(): number {
    return this.#queue.length
  }

  get closed(): boolean {
    return this.#closed
  }

  /** 结束迭代（进程退出 / 会话释放）；幂等。 */
  close(): void {
    if (this.#closed) return
    this.#closed = true
    for (const waiter of this.#waiters.splice(0)) waiter({ value: undefined as never, done: true })
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return { next: () => this.#next() }
  }

  #next(): Promise<IteratorResult<T>> {
    if (this.#queue.length > 0) return Promise.resolve({ value: this.#queue.shift() as T, done: false })
    if (this.#closed) return Promise.resolve({ value: undefined as never, done: true })
    return new Promise(resolve => { this.#waiters.push(resolve) })
  }
}
