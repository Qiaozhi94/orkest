/**
 * BUG-20261121002 —— 高频订阅源的通知合并：dsh 会话目录（`sessions.list`）在页面重载、成员成批结束时会在一两秒内连发数百次快照，
 * 会话面每收一次就整表重渲染、主线程被占满（首屏偶发 > 1 秒，F011 NFR-004 / AC-017）。
 * 合并口径：安静了一个窗口之后的第一次通知**立即**转发；窗口内其余通知合并成窗口末尾的一次（尾随，保证最后一次快照一定被读到）。
 * 只合并「通知」，不缓存快照——读取方仍在渲染时现读 `getSnapshot()`，拿到的永远是最新值（满足 `useSyncExternalStore`）。
 * @module @qiaozhi/orkest-core-ui/client/views/threads/coalesce-notify
 */

export type Subscribe = (listener: () => void) => () => void

export interface CoalesceClock {
  readonly now: () => number
  readonly setTimer: (fn: () => void, ms: number) => unknown
  readonly clearTimer: (handle: unknown) => void
}

const realClock: CoalesceClock = {
  now: () => Date.now(),
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: handle => { clearTimeout(handle as ReturnType<typeof setTimeout>) },
}

/** 会话面合并 dsh 会话目录通知的窗口（毫秒）：一屏刷新足够及时，又把连发的数百次压到每秒至多十次。 */
export const SESSION_LIST_COALESCE_MS = 100

/**
 * @param subscribe - 原订阅函数。
 * @param windowMs - 合并窗口。
 * @param clock - 测试注入的时钟；缺省真实计时器。
 * @returns 合并后的订阅函数（每个监听者各自一个窗口；退订同时取消未触发的尾随通知）。
 */
export function coalesceNotify(subscribe: Subscribe, windowMs: number, clock: CoalesceClock = realClock): Subscribe {
  return listener => {
    let last = Number.NEGATIVE_INFINITY
    let timer: unknown
    let pending = false
    const fire = (): void => { pending = false; timer = undefined; last = clock.now(); listener() }
    const off = subscribe(() => {
      if (pending) return
      const wait = last + windowMs - clock.now()
      if (wait <= 0) { fire(); return }
      pending = true
      timer = clock.setTimer(fire, wait)
    })
    return () => {
      off()
      if (pending) clock.clearTimer(timer)
      pending = false
    }
  }
}
