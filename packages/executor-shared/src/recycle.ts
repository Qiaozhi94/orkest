/**
 * F014 T011（spec FR-014；design §5「空闲回收」）——回收一个成员进程：在会话闸内调适配器的 `recycle` 动词，期间发出的 `exited`
 * 由事件中心打上 `cause: 'recycled'`。
 *
 * **只结束进程，不释放会话**（静默失效 #19）：不注销 agent、不撤 dsh 会话、不放写句柄、不改所有权记录；agent 据 `exited` 置为
 * 「已退出」，之后的续派经 `continue` 闸内原地复活。空闲判定与定时扫描在 `idle-recycler.ts`（T012），这里只管执行一次回收。
 * @module @qiaozhi/orkest-executor-shared/recycle
 */
import type { ExecutorAgent } from './agent.ts'

/** 一次回收的结论：`unsupported` = 适配器没有回收动词；`skipped` = 本实例没有存活进程；`failed` = 进程没退出（仍存活）或动词抛错。 */
export type RecycleResult = 'recycled' | 'skipped' | 'unsupported' | 'failed'

/** 回收动词的等待上限：进程不退或 stdout 被逃逸的后代握着时，闸不能一直被占（F014-CODE-002）。 */
export const RECYCLE_WAIT_MS = 30_000

export interface RecycleDeps {
  readonly agent: (sessionId: string) => ExecutorAgent | undefined
  readonly markRecycling: (sessionId: string, on: boolean) => void
  /** 会话串行闸（`ExecutorRegistry.exclusive`）。 */
  readonly exclusive: <T>(sessionId: string, fn: () => Promise<T>) => Promise<T>
  readonly log?: (message: string) => void
  /** 进闸后再确认一次仍空闲（排在续派之后时，那一轮已经开始，F014-CODE-011）；缺省不复核。 */
  readonly stillIdle?: (sessionId: string) => boolean
  /** 上一次回收的动词还没结束。 */
  readonly isRecycling?: (sessionId: string) => boolean
  /** 测试注入；缺省 {@link RECYCLE_WAIT_MS}。 */
  readonly waitMs?: number
}

/**
 * 在闸内回收一次。
 * @param deps - agent 查询、事件中心标记与会话闸。
 * @param sessionId - dsh session id。
 */
export function recycleSession(deps: RecycleDeps, sessionId: string): Promise<RecycleResult> {
  return deps.exclusive(sessionId, () => recycleInGate(deps, sessionId))
}

/** Already inside the same session's gate. */
export async function recycleInGate(deps: Omit<RecycleDeps, 'exclusive'>, sessionId: string): Promise<RecycleResult> {
    const agent = deps.agent(sessionId)
    if (agent?.alive !== true) return 'skipped'
    const session = agent.executorSession()
    if (session.recycle === undefined) return 'unsupported'
    if (deps.stillIdle?.(sessionId) === false) return 'skipped'
    // 上一次回收超时、动词还没结束：信号已发过（终止原语是一次性的），再等一遍只是白占闸（F014-CODE-017）。
    if (deps.isRecycling?.(sessionId) === true) return 'failed'
    deps.markRecycling(sessionId, true)
    let failure: string | undefined
    // 标记留到动词真正结束：超时后才到的退出仍是回收退出，不能落进下一次交付当成崩溃（#45，F014-CODE-017）。
    const finished = session.recycle()
      .catch((error: unknown) => { failure = error instanceof Error ? error.message : String(error) })
      .finally(() => { deps.markRecycling(sessionId, false) })
    const limit = deps.waitMs ?? RECYCLE_WAIT_MS
    let timer: ReturnType<typeof setTimeout> | undefined
    const expired = new Promise<'expired'>(resolve => { timer = setTimeout(() => { resolve('expired') }, limit); timer.unref?.() })
    const outcome = await Promise.race([finished, expired])
    clearTimeout(timer)
    if (outcome === 'expired') {
      // 放开闸：进程结束之前续派会被明确拒绝，页面显示「回收中」；进程一退出，下一次续派照常复活。
      deps.log?.(`成员进程回收：${sessionId} · 回收动词 ${String(limit)}ms 内没有结束`)
      return 'failed'
    }
    if (failure !== undefined) {
      deps.log?.(`成员进程回收：${sessionId} · 回收动词失败：${failure}`)
      return 'failed'
    }
    return agent.alive ? 'failed' : 'recycled'
}
