/**
 * F020 浏览器半边单测用的假时钟：`now()` + `setTimeout` / `clearTimeout`，`advance(ms)` 按到期先后依次触发（同刻按登记顺序）。
 * 浏览器模型只经 `Clock` 接口取时间与定时器，测试里不碰真实计时器。
 */
import type { Clock } from '../../src/client/clock.ts'

export interface FakeClock extends Clock {
  advance(ms: number): void
  /** 还挂着的定时器数（断言「没有遗留计时」用）。 */
  pending(): number
}

export function fakeClock(start = 1_000_000): FakeClock {
  let now = start
  let seq = 0
  const timers = new Map<number, { readonly at: number; readonly order: number; readonly fn: () => void }>()
  return {
    now: () => now,
    setTimeout(fn, ms) {
      const id = ++seq
      timers.set(id, { at: now + Math.max(0, ms), order: id, fn })
      return id
    },
    clearTimeout(handle) { timers.delete(handle as number) },
    advance(ms) {
      const end = now + ms
      for (;;) {
        let next: [number, { readonly at: number; readonly order: number; readonly fn: () => void }] | undefined
        for (const entry of timers) {
          if (entry[1].at > end) continue
          if (next === undefined || entry[1].at < next[1].at || (entry[1].at === next[1].at && entry[1].order < next[1].order)) next = entry
        }
        if (next === undefined) break
        timers.delete(next[0])
        now = next[1].at
        next[1].fn()
      }
      now = end
    },
    pending: () => timers.size,
  }
}
