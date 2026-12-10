/**
 * 会话所有权的进程内状态与小工具（从 takeover.ts 拆出：启动 claim 与接管共用，单文件守 350 行）。
 *
 * 状态以 `deps.store`（插件实例的 `OwnedSessionStore`）为键挂载，见 takeover.ts 文件头第 2 条。
 * @module @qiaozhi/orkest-executor-shared/takeover-state
 */
import { OWNED_SESSION_DOMAIN, type OwnedSessionStore } from './owned-session.ts'
import type { PersistedHandleLike, TakeoverDeps } from './takeover.ts'

/** 一个插件实例（以它的 `OwnedSessionStore` 为身份）持有的进程内状态。 */
export interface InstanceState {
  /** 已取得的写句柄：claim 与 takeover 之间唯一的传递载体（冻结 API 无处安放它）。 */
  readonly handles: Map<string, PersistedHandleLike>
  /** 正在取的写句柄（BUG-20261005001：启动 claim 与对账接管并发时等同一个，不各开一次）。 */
  readonly opening: Map<string, Promise<PersistedHandleLike>>
  /** 已注册活跃 agent 的会话 → 注销闭包。 */
  readonly live: Map<string, () => Promise<void> | void>
  /** F036 FR-002：启动 claim 结算后最终没接上的会话 → 原因；之后任一次取写句柄成功即清除（只在进程内）。 */
  readonly claimFailures: Map<string, string>
}

const instances = new WeakMap<OwnedSessionStore, InstanceState>()

/** 取（或建立）deps.store 代表的那一个插件实例的状态；见 takeover.ts 文件头第 2 条。 */
export function stateOf(deps: Pick<TakeoverDeps, 'store'>): InstanceState {
  let state = instances.get(deps.store)
  if (state === undefined) {
    state = { handles: new Map(), opening: new Map(), live: new Map(), claimFailures: new Map() }
    instances.set(deps.store, state)
  }
  return state
}

/**
 * 本实例给一个会话取写句柄的唯一入口：已持有直接用；正在取就等同一个。
 *
 * 启动 claim 与 Core 启动对账的接管是并发的，两边原来各自「查无句柄 → await → open(write)」，交错时本进程撞
 * 自己（`already owned by an active write handle`）：claim 失败无害，接管失败则执行落 unknown（BUG-20261005001）。
 * @param deps - 插件实例级依赖。
 * @param sessionId - dsh session id。
 * @returns 写句柄（已登记进实例状态）。
 */
export function acquireWrite(deps: Pick<TakeoverDeps, 'store' | 'persistence'>, sessionId: string): Promise<PersistedHandleLike> {
  const state = stateOf(deps)
  const held = state.handles.get(sessionId)
  if (held !== undefined) { state.claimFailures.delete(sessionId); return Promise.resolve(held) }
  const flying = state.opening.get(sessionId)
  if (flying !== undefined) return flying
  const opening = deps.persistence.open(sessionId, 'write')
    // F036：取写句柄成功（显式 claim、takeover、续派前的接管）即清除启动接管的失败事实。
    .then(handle => { state.handles.set(sessionId, handle); state.claimFailures.delete(sessionId); return handle })
    .finally(() => { state.opening.delete(sessionId) })
  state.opening.set(sessionId, opening)
  return opening
}

/** 当前时间：默认 `Date.now`，测试与遥测可注入。 */
export function nowOf(deps: Pick<TakeoverDeps, 'now'>): number {
  return deps.now?.() ?? Date.now()
}

/** 把任意抛出物变成可读原因（不得吞原始文本）。 */
export function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 未知会话的统一原因：store 里没有就不猜（spec §3 边界场景的纪律）。 */
export function unknownSession(sessionId: string): string {
  return `${OWNED_SESSION_DOMAIN}: session "${sessionId}" is not recorded as owned; refuse to guess`
}
