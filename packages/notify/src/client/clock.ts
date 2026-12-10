/**
 * F020 浏览器半边的时钟接口：模型只经它取时间与定时器（单测注入假时钟，页面里用 {@link browserClock}）。
 * @module @qiaozhi/orkest-notify/client/clock
 */
export interface Clock {
  now(): number
  setTimeout(fn: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
}

export const browserClock: Clock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: handle => { globalThis.clearTimeout(handle as Parameters<typeof globalThis.clearTimeout>[0]) },
}
