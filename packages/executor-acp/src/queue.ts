/**
 * 事件队列（`ExecutorSession.events` 的实现；与 executor-claude-code 同一语义，插件之间不共享实现故各持一份）。
 *
 * 语义与冻结接口一致：**迭代结束代表进程退出**——只有 `close()` 才让 `for await` 收尾，
 * 空闲时迭代挂起而不是空转。单个消费者（共享层是唯一订阅方），背压不做（v0.1 事件量小，
 * 与 spike 同口径；真要背压时改的是共享层的泵，不是这里）。
 */

import type { ExecutorEvent } from '@qiaozhi/orkest-contracts'

/** 单消费者异步事件队列。 */
export class EventQueue implements AsyncIterable<ExecutorEvent> {
  readonly #buffer: ExecutorEvent[] = []
  readonly #waiters: ((result: IteratorResult<ExecutorEvent>) => void)[] = []
  #closed = false

  /** 入队；已关闭后写入是 no-op（进程退出之后到达的帧不得掀掉宿主）。 */
  push(event: ExecutorEvent): void {
    if (this.#closed) return
    const waiter = this.#waiters.shift()
    if (waiter !== undefined) waiter({ value: event, done: false })
    else this.#buffer.push(event)
  }

  /** 结束迭代（进程退出 / 释放）。幂等。 */
  close(): void {
    if (this.#closed) return
    this.#closed = true
    for (const waiter of this.#waiters.splice(0)) {
      waiter({ value: undefined as never, done: true })
    }
  }

  get closed(): boolean {
    return this.#closed
  }

  [Symbol.asyncIterator](): AsyncIterator<ExecutorEvent> {
    return {
      next: (): Promise<IteratorResult<ExecutorEvent>> => {
        const buffered = this.#buffer.shift()
        if (buffered !== undefined) return Promise.resolve({ value: buffered, done: false })
        if (this.#closed) return Promise.resolve({ value: undefined as never, done: true })
        return new Promise(resolve => {
          this.#waiters.push(resolve)
        })
      },
    }
  }
}
