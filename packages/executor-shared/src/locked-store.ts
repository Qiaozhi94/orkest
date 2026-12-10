/**
 * F033-CODE-028 / 037：执行器存储域**持锁后**才打开（与 core-storage 的 CODE-002 同口径）——被拒的实例不碰数据根
 * （打开即对 owned_sessions 做 backup-and-skip）。按需打开：首个读写先取锁再 open（幂等、并发合流、失败可重试）；
 * 没有锁服务时维持现状直接打开。所有读写都先 await 它，否则会撞上 store 的 fail-loud「not open」。
 * @module @qiaozhi/orkest-executor-shared/locked-store
 */
import type { OwnedSessionStore } from './owned-session.ts'
import type { InstanceLockLike } from './startup-claim.ts'

export function lockGatedStore(
  opened: OwnedSessionStore,
  lock: () => InstanceLockLike | undefined,
  log: (message: string) => void,
): { readonly store: OwnedSessionStore; readonly everOpened: () => boolean } {
  let ready: Promise<void> | undefined
  let everOpened = false
  const ensureOpen = (): Promise<void> => {
    ready ??= (async () => {
      const current = lock()
      if (current !== undefined) {
        const acquired = await current.acquire()
        if (!acquired.ok) throw new Error(`orkest-executor 存储域未打开：${acquired.message}`)
      }
      await opened.open()
      everOpened = true
    })().catch((error: unknown) => {
      ready = undefined
      log(`[orkest] orkest-executor 存储域打开失败：${String(error)}`)
      throw error
    })
    return ready
  }
  const store: OwnedSessionStore = {
    open: ensureOpen,
    close: () => opened.close(),
    get: async sessionId => { await ensureOpen(); return opened.get(sessionId) },
    list: async () => { await ensureOpen(); return opened.list() },
    upsert: async record => { await ensureOpen(); return opened.upsert(record) },
    markState: async (sessionId, state, at) => { await ensureOpen(); return opened.markState(sessionId, state, at) },
  }
  return { store, everOpened: () => everOpened }
}
