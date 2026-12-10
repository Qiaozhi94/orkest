/**
 * F011 T022（IR-003）—— 会话面订阅 Core 的会话列表推送流 `orkestProjection.watchRoomList`：首条到达即 ready；
 * 流断开（报错或意外结束）时保留上一次的列表、标「正在重新连接」，退避后重订阅（与任务列表同一口径，BUG-20261004005）。
 * @module @qiaozhi/orkest-core-ui/client/views/threads/room-list
 */
import type { RoomListRow } from '@qiaozhi/orkest-core-service/types'

export type RoomListState =
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly rows: readonly RoomListRow[]; readonly reconnecting: boolean }
  | { readonly status: 'error'; readonly message: string }

export interface RoomListSource {
  get(): RoomListState
  subscribe(listener: () => void): () => void
  dispose(): void
}

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e))

/**
 * @param watch - `api.watchRoomList`。
 * @param opts.retryMs - 首次退避（逐次翻倍，上限 30 秒）。
 */
export function createRoomListSource(watch: () => AsyncIterable<readonly RoomListRow[]>, opts: { readonly retryMs?: number } = {}): RoomListSource {
  let state: RoomListState = { status: 'loading' }
  const listeners = new Set<() => void>()
  let disposed = false
  let timer: ReturnType<typeof setTimeout> | undefined
  /** 当前订阅的迭代器：卸载时主动 `return()`，取消立即传到网关流（F011-CODE-008），不等下一次推送。 */
  let current: AsyncIterator<readonly RoomListRow[]> | undefined
  const set = (next: RoomListState): void => { state = next; for (const l of listeners) l() }
  const retryBase = opts.retryMs ?? 1000
  const run = (attempt: number): void => {
    void (async () => {
      let failure: unknown = new Error('推送意外结束')
      let it: AsyncIterator<readonly RoomListRow[]> | undefined
      try {
        // 开流本身也在错误边界内：watch / 迭代器工厂同步抛错同样进 error 态并退避（F011-CODE-014）。
        it = watch()[Symbol.asyncIterator]()
        current = it
        for (;;) {
          const next = await it.next()
          if (disposed) return
          if (next.done === true) break
          attempt = 0
          set({ status: 'ready', rows: next.value, reconnecting: false })
        }
      } catch (e) { failure = e } finally { if (it !== undefined && current === it) current = undefined }
      if (disposed) return
      if (state.status === 'ready') set({ ...state, reconnecting: true })
      else set({ status: 'error', message: messageOf(failure) })
      timer = setTimeout(() => { if (!disposed) run(attempt + 1) }, Math.min(retryBase * 2 ** attempt, 30_000))
    })()
  }
  run(0)
  return {
    get: () => state,
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener) } },
    dispose() {
      disposed = true
      if (timer !== undefined) clearTimeout(timer)
      listeners.clear()
      void current?.return?.().catch(() => undefined)
      current = undefined
    },
  }
}
