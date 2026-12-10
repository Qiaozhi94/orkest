/**
 * F014 T010（spec FR-014 / NFR-003；design §5「空闲回收」）——按会话的串行闸。
 *
 * 回收（结束空闲进程）、复活（按 `cliSessionId` 拉起新进程）与续派对同一会话必须串行：此前唯一的按会话合流点是复活器的
 * `inFlight`，`sessionAlive` 为真 → 回收开始 → 续派撞上正在退出的进程，会报 `process_exit`。
 *
 * **闸不可重入，只在外层入口获取**：`continue` / `takeover` / 回收（`ExecutorRegistry.exclusive`）。闸内调用的原语——复活器、
 * `lifecycle.revive`、`agent.followupAndWait`——一律不再取闸，所以不存在嵌套获取（检视 F014-DOC-005）。`start` 不取闸：它新建会话，
 * 会话 id 此前不存在，不可能与回收竞态。
 * @module @qiaozhi/orkest-executor-shared/session-gate
 */
import type { TakeoverOptions } from '@qiaozhi/orkest-contracts'

export class SessionGate {
  readonly #tails = new Map<string, Promise<unknown>>()

  /**
   * 在该会话的闸内执行 `fn`：等前一个持有者结束（无论成败）后才开始。
   * @param sessionId - dsh session id。
   * @param fn - 闸内动作；**不得**再对同一会话取闸（不可重入）。
   */
  run<T>(sessionId: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.#tails.get(sessionId) ?? Promise.resolve()
    const next = previous.catch(() => undefined).then(fn)
    const tail = next.catch(() => undefined)
    this.#tails.set(sessionId, tail)
    void tail.then(() => { if (this.#tails.get(sessionId) === tail) this.#tails.delete(sessionId) })
    return next
  }
}

/** 闸内复活所需的依赖（由注册表注入）。 */
export interface ReviveIfExitedDeps {
  /** 本实例里该会话的 agent 是否存活；`undefined` = 本实例没有这个 agent。 */
  readonly alive: (sessionId: string) => boolean | undefined
  /** 显式接管的能力闸（`resume` 为 false 即抛 `unsupported`，F008-DOC-031）。 */
  readonly requireResume: (sessionId: string) => Promise<void>
  /** 复活原语（`member-revive.ts`，不取闸）。 */
  readonly revive: (sessionId: string, opts?: TakeoverOptions) => Promise<void>
  /** TR-001：复活结论写一行日志（会话 id、执行器、结论 + 原因）。 */
  readonly log?: (line: string) => void
  readonly executorOf?: (sessionId: string) => string | undefined
}

/** 注册表装配闸内复活依赖。 */
export function reviveDepsOf(
  lifecycle: { agent(id: string): { readonly alive: boolean } | undefined; executorOf(id: string): string | undefined },
  requireResume: ReviveIfExitedDeps['requireResume'],
  revive: ReviveIfExitedDeps['revive'],
  log: ((line: string) => void) | undefined,
): ReviveIfExitedDeps {
  return { alive: id => lifecycle.agent(id)?.alive, requireResume, revive, executorOf: id => lifecycle.executorOf(id), ...(log === undefined ? {} : { log }) }
}

/**
 * 进程已退出（回收或崩溃）就先原地复活，带本次请求的审批档（静默失效 #27）；进程活着或本实例没有该 agent 时什么都不做。
 * 只在闸内调用。
 * @returns 是否复活了。
 */
export async function reviveIfExited(deps: ReviveIfExitedDeps, sessionId: string, opts?: TakeoverOptions): Promise<boolean> {
  if (deps.alive(sessionId) !== false) return false
  await deps.requireResume(sessionId)
  const who = `${sessionId} · ${deps.executorOf?.(sessionId) ?? '执行器未知'}`
  try {
    await deps.revive(sessionId, opts)
  } catch (error) {
    deps.log?.(`成员进程复活：${who} → 复活失败：${error instanceof Error ? error.message : String(error)}`)
    throw error
  }
  deps.log?.(`成员进程复活：${who} → 复活成功`)
  return true
}
