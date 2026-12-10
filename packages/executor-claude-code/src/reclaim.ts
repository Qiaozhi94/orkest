/**
 * F033 T035（`FR-012`）— 插件卸载时回收本插件经 runner 拉起、尚未退出的进程。
 *
 * 只包一层 runner 的 `spawn` 记账，回收走 `ManagedProcess.terminate()`（→ `ctx.subprocess` 的 range 回收），
 * 不另起任何 kill（静默失效 #1）。回收有上限：dsh 收到信号后给整个应用 5 秒，Orkest 各插件关闭不超过 3 秒；
 * 超限只放弃等待，seam 照样在 graceMs 后升级 SIGKILL。codex / opencode 插件早有同样的回收，这里补齐 claude-code。
 */
import type { LocalRunner, ManagedProcess } from '@qiaozhi/orkest-runner-local'

/** 卸载回收的等待上限。 */
export const RECLAIM_BUDGET_MS = 2000

export interface ReclaimingRunner {
  /** 记账后的 runner（其余成员原样转给原 runner）。 */
  readonly runner: LocalRunner
  /** 回收全部尚未退出的进程（有上限）。 */
  reclaim(): Promise<void>
}

export function reclaimingRunner(runner: LocalRunner, budgetMs: number = RECLAIM_BUDGET_MS): ReclaimingRunner {
  const live = new Set<ManagedProcess>()
  const spawn = (spec: Parameters<LocalRunner['spawn']>[0]): ManagedProcess => {
    const proc = runner.spawn(spec)
    live.add(proc)
    void proc.exit.then(() => { live.delete(proc) }, () => { live.delete(proc) })
    return proc
  }
  const tracked = new Proxy(runner, {
    get(target, prop) {
      if (prop === 'spawn') return spawn
      const value = Reflect.get(target, prop, target) as unknown
      return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value
    },
  })
  return {
    runner: tracked,
    async reclaim() {
      let timer: ReturnType<typeof setTimeout> | undefined
      const limit = new Promise<void>(resolve => { timer = setTimeout(resolve, budgetMs) })
      await Promise.race([Promise.allSettled([...live].map(p => p.terminate())), limit])
      clearTimeout(timer)
    },
  }
}
