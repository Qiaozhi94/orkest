/**
 * F005 T016：派工的终态 / 提交钩子（design §4「钩子的触发点与时序」、DQ-023，DOC-052 / 066 / 073）。
 *
 * - 写终态 / submitted 的一步只**登记**（`terminal()` / `submitted()`），不在写入它的那次串行队列任务里调用监听器：
 *   监听器会调用 `propose` 等入口，它们自己要进同一个串行队列，嵌套 `queue.run` 会死锁。登记之后以 `setTimeout(0)` 异步交给监听器，
 *   写入方从不 await 监听器。
 * - 就绪之前（启动对账期间）的登记一律丢弃：对账在 `start()` 的 `queue.run` 里、`markReady` 之前，此时 `propose` 会被
 *   `not_ready` 拒绝；由就绪后的补发扫描（`DispatchService.replayHooks`）统一补发，它同时覆盖「写完终态即崩溃」。
 * - `proposed → cancelled`（拒绝 / 过期）不登记：推荐从未运行，不是任何并行组的成员，也不会产生下一步建议。
 * - F033 FR-010：`close()` 之后丢弃排队中的通知；执行中的通知链在调用下一个监听器（它们会碰存储）之前发现已关闭即返回。
 */
import type { Dispatch } from '@qiaozhi/orkest-core-domain'

import { runInHook } from './hook-scope.ts'

export type DispatchListener = (dispatch: Dispatch) => void | Promise<void>

export class DispatchHooks {
  readonly #terminal: DispatchListener[] = []
  readonly #submitted: DispatchListener[] = []
  readonly #inFlight = new Set<Promise<void>>()
  readonly #log: (message: string) => void
  #ready = false
  #closed = false

  constructor(log: (message: string) => void = message => { console.error(message) }) {
    this.#log = log
  }

  onTerminal(listener: DispatchListener): () => void {
    this.#terminal.push(listener)
    return () => { this.#terminal.splice(this.#terminal.indexOf(listener), 1) }
  }

  onSubmitted(listener: DispatchListener): () => void {
    this.#submitted.push(listener)
    return () => { this.#submitted.splice(this.#submitted.indexOf(listener), 1) }
  }

  markReady(): void {
    this.#ready = true
  }

  /** 关停（F033 FR-010）：此后的登记与排队中的通知一律丢弃，监听器不再被调用。 */
  close(): void {
    this.#closed = true
  }

  /** 派工落到终态（settled / failed / cancelled）之后登记。 */
  terminal(dispatch: Dispatch): void {
    this.#notify(this.#terminal, dispatch)
  }

  /** 派工进入 submitted 之后登记。 */
  submitted(dispatch: Dispatch): void {
    this.#notify(this.#submitted, dispatch)
  }

  /** 补发扫描直接交给终态监听器（与运行期同一条通知路径）。 */
  replayTerminal(dispatch: Dispatch): void {
    this.terminal(dispatch)
  }

  /** 等全部已发出的通知跑完（测试与关停用）。 */
  async idle(): Promise<void> {
    while (this.#inFlight.size > 0) await Promise.allSettled(this.#inFlight)
  }

  #notify(listeners: readonly DispatchListener[], dispatch: Dispatch): void {
    if (!this.#ready || this.#closed || listeners.length === 0) return
    const snapshot = [...listeners]
    const work = new Promise<void>(resolve => { setTimeout(resolve, 0) })
      .then(async () => {
        for (const listener of snapshot) {
          if (this.#closed) return
          try {
            // 在钩子作用域里跑：关闭之后监听器再经 Core 写存储会被 guardHookWrites 当场拒绝（F033 FR-010）。
            await runInHook(() => this.#closed, () => listener(dispatch))
          } catch (error) {
            this.#log(`[orkest] 派工钩子处理失败（${dispatch.dispatch_id}）：${String(error)}`)
          }
        }
      })
    const tracked = work.finally(() => { this.#inFlight.delete(tracked) })
    this.#inFlight.add(tracked)
  }
}
