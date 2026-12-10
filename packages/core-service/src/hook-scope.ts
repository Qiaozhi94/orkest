/**
 * F033 FR-010（T037 实测补齐）：关停后，**执行中的钩子监听器**在碰存储前发现已关闭即返回。
 *
 * `DispatchHooks.close()` 只能挡住排队中的通知与下一个监听器；已经在跑的监听器（落推荐要等一次真实探测，几秒）
 * 会在 Core 有上限的等待结束、存储关闭之后才醒来写存储，日用实例实测报「store is not open」。这里用
 * AsyncLocalStorage 标出「这次写入发生在钩子监听器里」：钩子已关闭时，经 Core 写存储（`CoreStore.put` 与 operation
 * 日志的写方法）当场拒绝、不碰底层存储；钩子之外的在途工作（交付、事件绑定）照常写完——它们由有上限的等待兜住。
 */
import { AsyncLocalStorage } from 'node:async_hooks'

import type { CoreStore, OperationLog } from '@qiaozhi/orkest-core-storage'

const scope = new AsyncLocalStorage<() => boolean>()

/** 在钩子作用域里跑一个监听器（`closed` 反映钩子是否已关闭）。 */
export function runInHook<T>(closed: () => boolean, fn: () => T): T {
  return scope.run(closed, fn)
}

/** 当前调用链是否处在一个已关闭的钩子里。 */
export function inClosedHook(): boolean {
  return scope.getStore()?.() === true
}

const refuse = (): Promise<never> => Promise.reject(new Error('核心服务关停中：钩子监听器不再写存储'))

/** 包一层存储与 operation 日志：已关闭钩子里的写入当场拒绝，其余原样转发。 */
export function guardHookWrites(store: CoreStore, operations: OperationLog): { store: CoreStore; operations: OperationLog } {
  return {
    store: { ...store, put: (table, record) => (inClosedHook() ? refuse() : store.put(table, record)) },
    operations: {
      ...operations,
      begin: (draft, at) => (inClosedHook() ? refuse() : operations.begin(draft, at)),
      advance: (id, phase, patch) => (inClosedHook() ? refuse() : operations.advance(id, phase, patch)),
      settle: (id, outcome, at) => (inClosedHook() ? refuse() : operations.settle(id, outcome, at)),
      fail: (id, code, at) => (inClosedHook() ? refuse() : operations.fail(id, code, at)),
      revokeDelivery: (id, reason, at) => (inClosedHook() ? refuse() : operations.revokeDelivery(id, reason, at)),
    },
  }
}
