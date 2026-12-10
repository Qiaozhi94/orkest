/**
 * 推送流的保活循环：打开 → 逐项交给 `onItem` → 流结束或出错时按退避重开（1 秒起翻倍，最多 30 秒），直到 `signal` 取消。
 * 取消信号一路传给流（静默失效 #25：网关据此结束服务端的流，页面关闭 / 插件卸载时不留挂着的流）。
 * @module @qiaozhi/orkest-notify/client/stream-loop
 */
import type { Clock } from './clock.ts'

export const RETRY_FIRST_MS = 1000
export const RETRY_MAX_MS = 30_000

export interface StreamLoopHooks<T> {
  /** 每次打开流之后调一次（投递流用它立即上报在场）。 */
  readonly opened?: () => void
  readonly onItem: (item: T) => void
  /** 本代流失败（含意外结束）；之后会自动重开。 */
  readonly onFailure?: (message: string) => void
  /**
   * 终态项：服务端推完它即结束流（如收件箱的 `{ ok: false, … }`，原因已在项里）。最后一项是终态项时，这一代流的正常结束
   * 不再调 `onFailure`——否则「连接已结束」会盖掉项里的真正原因（F020-CODE-005）；退避重开照旧。
   */
  readonly terminal?: (item: T) => boolean
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))

export function runStreamLoop<T>(open: (signal: AbortSignal) => AsyncIterable<T>, signal: AbortSignal, clock: Clock, hooks: StreamLoopHooks<T>): void {
  let attempt = 0
  const once = async (): Promise<void> => {
    if (signal.aborted) return
    // 每一代流一个子信号：外层取消时结束，这一代结束后也不留监听。
    const generation = new AbortController()
    const abort = (): void => { generation.abort() }
    signal.addEventListener('abort', abort, { once: true })
    let failure: string | undefined
    try {
      const iterable = open(generation.signal)
      hooks.opened?.()
      let ended = false
      for await (const item of iterable) {
        attempt = 0
        ended = hooks.terminal?.(item) === true
        hooks.onItem(item)
      }
      failure = ended ? undefined : '连接已结束'
    } catch (error) {
      failure = messageOf(error)
    } finally {
      signal.removeEventListener('abort', abort)
      generation.abort()
    }
    if (signal.aborted) return
    if (failure !== undefined) hooks.onFailure?.(failure)
    const delay = Math.min(RETRY_FIRST_MS * 2 ** attempt, RETRY_MAX_MS)
    attempt += 1
    const clear = (): void => { clock.clearTimeout(timer) }
    const timer = clock.setTimeout(() => { signal.removeEventListener('abort', clear); void once() }, delay)
    signal.addEventListener('abort', clear, { once: true })
  }
  void once()
}
