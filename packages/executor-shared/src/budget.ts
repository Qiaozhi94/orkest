/**
 * F033 T035（`FR-012`）— 退出预算。
 *
 * dsh 收到 SIGTERM 后给整个应用 5 秒（上游 `process-shutdown.ts`），超时强退；Orkest 各插件的关闭总时长不超过 3 秒：
 * 单个适配器 dispose 上限 2 秒，`releaseAll` 并行、总上限 3 秒。超限只放弃等待并留一行日志——进程回收仍在 seam 里进行
 * （SIGTERM → graceMs → SIGKILL；宿主退出时 subprocess-local 的 `terminateForHostExit` 兜底），绝不另起 kill（静默失效 #1）。
 */

/** 单个适配器 dispose 的等待上限。 */
export const DISPOSE_TIMEOUT_MS = 2000

/** `releaseAll` 的总等待上限。 */
export const RELEASE_ALL_TIMEOUT_MS = 3000

/** 有上限地等一个 Promise：按时完成返回 true；超限返回 false（不取消底层工作）。失败视为完成（错误由调用方另行记录）。 */
export async function withinBudget(work: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const limit = new Promise<false>(resolve => { timer = setTimeout(() => { resolve(false) }, ms) })
  try {
    return await Promise.race([work.then(() => true, () => true), limit])
  } finally {
    clearTimeout(timer)
  }
}
