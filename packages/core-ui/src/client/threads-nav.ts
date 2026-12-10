/**
 * F020 T005（IR-002）—— 会话面的两份跨组件状态（浏览器半边单例，同 `surface-state.ts`）：
 * - `threadsPending`：要会话面选中的会话（全局搜索结果、`orkestWorkbench.open` 共用这一个通道；会话面消费后清除）。
 *   放在组件外：`open` 可能发生在工作台尚未挂载时（先选面板再挂载），React 局部状态接不住；
 * - `threadsViewing`：会话面右侧正打开的 Orkest 会话（原生会话、新会话页不算），`orkestWorkbench.current` 在会话面读它。
 * @module @qiaozhi/orkest-core-ui/client/threads-nav
 */

export interface ValueCell<T> {
  get(): T
  set(next: T): void
  subscribe(listener: () => void): () => void
}

/**
 * 最小可订阅值：`set` 与当前值等价（`same`，缺省按引用）时不通知，`get` 在不变时返回同一对象（满足 useSyncExternalStore）。
 * @param initial - 初值。
 * @param same - 等价判定。
 */
export function createValueCell<T>(initial: T, same: (a: T, b: T) => boolean = Object.is): ValueCell<T> {
  let current = initial
  const listeners = new Set<() => void>()
  return {
    get: () => current,
    set(next) {
      if (same(current, next)) return
      current = next
      for (const l of listeners) l()
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
}

/** 要会话面选中的会话：任务里的会话带 `taskId`（落「任务」档），独立会话不带（落「独立」档）；`focusDispatchId` 是要定位的派工。 */
export interface ThreadsTarget {
  readonly roomId: string
  readonly taskId?: string
  readonly focusDispatchId?: string
}

/** 会话面右侧正打开的 Orkest 会话。 */
export interface ThreadsViewing {
  readonly roomId: string
  readonly taskId?: string
}

export const sameViewing = (a: ThreadsViewing | undefined, b: ThreadsViewing | undefined): boolean =>
  a === b || (a !== undefined && b !== undefined && a.roomId === b.roomId && a.taskId === b.taskId)

export const threadsPending = createValueCell<ThreadsTarget | undefined>(undefined)
export const threadsViewing = createValueCell<ThreadsViewing | undefined>(undefined, sameViewing)
