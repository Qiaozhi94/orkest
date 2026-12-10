/**
 * 可观察值（`getSnapshot` / `subscribe`，供 `useSyncExternalStore`）：控制器把收件箱、提示栈与弹层状态各放一格，界面只订阅。
 * @module @qiaozhi/orkest-notify/client/cell
 */
export interface Cell<T> {
  get(): T
  set(next: T): void
  update(fn: (prev: T) => T): void
  subscribe(listener: () => void): () => void
}

export function cell<T>(initial: T): Cell<T> {
  let value = initial
  const listeners = new Set<() => void>()
  const set = (next: T): void => {
    if (Object.is(next, value)) return
    value = next
    for (const l of listeners) l()
  }
  return {
    get: () => value,
    set,
    update: fn => { set(fn(value)) },
    subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener) } },
  }
}
