/**
 * F036（design §2）：启动 claim 的结算信号与门控的「已打开」标记。
 *
 * 门控行（`./startup-gate`）与主行（`index.ts`）同包，经**同一个模块实例**共享这份状态——不是服务、不进 contracts，
 * 也不是跨插件 value-import（静默失效 #5 管的是插件之间）。主行在启动 claim 结算或卸载时调用 `settleStartupClaim()`，
 * 门控的 init 等 `startupClaimSettled()`；两者都只在进程内有意义，重启即重新得出。
 * @module @qiaozhi/orkest-executor-shared/startup-gate-state
 */

/** 一份结算信号 + 门的状态。 */
export interface StartupGateState {
  /** 启动 claim 结算（首轮结论、重试结束、卸载或 `apply` 抛错）时兑现，只兑现一次。 */
  readonly settled: Promise<void>
  /** 兑现 `settled`；多次调用无副作用。 */
  settle(): void
  /** 门一经打开，进程内保持打开（design §5「门控与主行的生命周期解耦」）。 */
  opened: boolean
}

/** 造一份新的状态（门控逻辑的单测各用一份）。 */
export function createStartupGateState(): StartupGateState {
  let resolve: () => void = () => {}
  const settled = new Promise<void>(r => { resolve = r })
  return { settled, settle: () => { resolve() }, opened: false }
}

let current = createStartupGateState()

/** 进程内唯一的那份状态（门控行与主行共用）。 */
export function startupGateState(): StartupGateState {
  return current
}

/** 启动 claim 已结算的信号。 */
export function startupClaimSettled(): Promise<void> {
  return current.settled
}

/** 主行在启动 claim 结算、卸载或 `apply` 抛错时调用；多次调用无副作用。 */
export function settleStartupClaim(): void {
  current.settle()
}

/** 仅测试：换一份新的状态，让同一个测试文件逐条断言主行的结算点。 */
export function resetStartupGateStateForTest(): void {
  current = createStartupGateState()
}
