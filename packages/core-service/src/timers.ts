/** 派工服务的计时常量与真实计时器（`DispatchService` 的缺省；测试注入 `ManualTimers`）。从 `dispatch.ts` 拆出（单文件 ≤ 350 行）。 */
import type { Timers } from './dispatch-types.ts'

/** staleness 扫描间隔（阈值 60 秒，15 秒一扫足够及时）。 */
export const STALENESS_SCAN_MS = 15_000

/** DQ-003：3 秒启动窗口。 */
export const START_WINDOW_MS = 3000

export const realTimers: Timers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: handle => { clearTimeout(handle as ReturnType<typeof setTimeout>) },
}
