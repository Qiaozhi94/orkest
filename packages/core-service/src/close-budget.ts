/**
 * F033 FR-010 / F033-CODE-012 — Core 关停的时长预算（不带装饰器的小模块，测试可直接导入）。
 *
 * 关停顺序：门控先拒新 → 启动途中的 start() 最多等 `START_WAIT_ON_CLOSE_MS` → facade 收尾最多等 `FACADE_CLOSE_WAIT_MS`
 * → 归还存储租约。core-storage 的租约等待上限（`LEASE_WAIT_MS`）必须长于两者之和，且整个插件关闭不超过 FR-012 的 3 秒
 * （F033-CODE-030：两段压到 0.5 + 1.5 秒，存储等待 2.5 秒）。
 * @module @qiaozhi/orkest-core-service/close-budget
 */

/** 关停时等启动途中的 start() 的上限。 */
export const START_WAIT_ON_CLOSE_MS = 500

/** facade 收尾（关钩子、停定时器、在途工作）的等待上限。 */
export const FACADE_CLOSE_WAIT_MS = 1500

/** Core 收尾的最长时间。 */
export const CORE_CLOSE_BUDGET_MS = START_WAIT_ON_CLOSE_MS + FACADE_CLOSE_WAIT_MS
