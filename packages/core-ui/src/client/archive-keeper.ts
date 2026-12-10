/**
 * F011-CODE-012 —— 会话面归档当前 dsh 会话后，上游会在归档快照传播之后（异步）清空主区。回选器在几个时点检查主区：
 * 被清空（`activePanel` 为 null）才选回工作台；还在工作台上就继续等；已是别的面板（用户打开了插件 / 设置等）即整轮取消。
 * 经 Orkest 入口的主动导航调 `cancel`；再次归档只保留最后一轮。回选器挂在客户端插件级（工作面卸载后仍要能选回）。
 * 导航世代（F011-CODE-012 Round 2）：归档开始时 `begin()` 取票，期间任何 `cancel()`（主动导航）都使票据过期——归档请求晚回来也
 * 不能再安排回选；插件卸载 `dispose()` 后一律不再回选。
 * @module @qiaozhi/orkest-core-ui/client/archive-keeper
 */

export interface ArchiveKeeper {
  /** 归档开始：取当前导航世代的票据。 */
  begin(): number
  /** 归档成功后凭票安排回选（取消上一轮）；票据已过期（期间有过主动导航）则不安排。 */
  schedule(ticket: number): void
  /** 用户主动导航：取消未到期的回选，并使在途票据过期。 */
  cancel(): void
  /** 插件卸载：取消并永久停用。 */
  dispose(): void
}

export interface ArchiveKeeperOptions {
  readonly ownKey: string
  readonly select: () => void
  /** 当前主区面板；`undefined` 表示宿主不提供（读不到时按「被清空」处理，保持旧行为）。 */
  readonly activePanel: () => string | null | undefined
  readonly delays?: readonly number[]
  readonly setTimer?: (fn: () => void, ms: number) => unknown
  readonly clearTimer?: (timer: unknown) => void
}

export function createArchiveKeeper(opts: ArchiveKeeperOptions): ArchiveKeeper {
  const setTimer = opts.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms))
  const clearTimer = opts.clearTimer ?? (t => { clearTimeout(t as ReturnType<typeof setTimeout>) })
  let pending: unknown[] = []
  let generation = 0
  let disposed = false
  const clear = (): void => { for (const t of pending) clearTimer(t); pending = [] }
  const cancel = (): void => { generation += 1; clear() }
  const check = (): void => {
    const panel = opts.activePanel()
    if (panel === opts.ownKey) return
    if (panel === null || panel === undefined) { opts.select(); return }
    cancel()
  }
  return {
    begin: () => generation,
    schedule(ticket) {
      if (disposed || ticket !== generation) return
      clear()
      pending = (opts.delays ?? [100, 500, 1500]).map(ms => setTimer(check, ms))
    },
    cancel,
    dispose() { disposed = true; cancel() },
  }
}
