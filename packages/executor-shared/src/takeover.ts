/**
 * T011 / FR-006 / NFR-002 / AC-005 —— 会话所有权与接管（design §5 的四步配方）。
 *
 * ADR-0009 修订记录（D-02 / D-06）+ F001 T037 实测确立的链路：
 *
 * ```text
 * 启动 claim：读 OwnedSession → 对每个 state != released 的会话 open(id,'write')   // 只 claim，不读日志
 * 接管 takeover：open(id,'write') → handle.read(0) → turnClosers 补闭合（有补写才 append）
 *                → sessions.prepare(id, restoredSessionOptions(...)) → makeAgent(session, id)
 *                → 补写未落盘的尾巴 → sessions.enter + announce → agents.register(agent) → store 落 registered
 * ```
 *
 * 为什么 claim 必须发生在任何解析之前：`resolveAgent` 没有事件也没有可覆盖点，懒注册不可行，
 * 只 claim 不注册就能让 dsh 的 stock resume 撞在写所有权上**明确失败**（spec §3 边界场景）。
 *
 * 本模块内被测试锁死的两条选择：
 * 1. **重复 takeover 是幂等 no-op**（同一 deps 实例内）：第二次不产生第二个 agent、第二份
 *    `prepare`、第二次冷读。进程退出/插件卸载路径本来就会重复走到这里，把「已接管」变成
 *    启动期假失败的代价更大。
 * 2. **claim 与 takeover 之间复用同一个写句柄**：冻结的 `ClaimOutcome` 无处安放句柄，故句柄与
 *    已注册 agent 挂在 **`deps.store`** 上（`WeakMap` 以 store 实例为键）。store 由插件实例
 *    创建一次，所以 **deps 可以每次调用重建**（服务层实际就是这么装配的）；两个插件实例各有
 *    自己的 store，互不共享状态，而跨实例/跨进程的写所有权冲突仍由 `open(id,'write')` 拒绝。
 *
 * clearTurnClosers 走**精确版本的静态依赖**（`@deepseek-ai/dsh-session` 公开导出），不保留 spike
 * 里的动态 import 降级路径：缺失时应该在类型检查/加载期就红，而不是运行时静默「假装修复过」。
 */

import { restoredSessionOptions, turnClosers } from './restore.ts'
import { OWNED_SESSION_DOMAIN } from './owned-session.ts'
import type { OwnedSessionStore } from './owned-session.ts'
import { acquireWrite, nowOf, reasonOf, stateOf, unknownSession } from './takeover-state.ts'

// 纯函数拆到 restore.ts（文件行数上限）；原样 re-export，调用方 import 路径不变。
export { restoredSessionOptions, turnClosers } from './restore.ts'
// 启动 claim 拆到 claim.ts（同上）。
export { CLAIM_RETRY_DELAYS_MS, claimOnActivation, claimOwnedSessions, claimSession, recordClaimOutcomes, retryConflictedClaims, startupClaimFailureOf } from './claim.ts'
export type { ClaimOutcome } from './claim.ts'

/** `SessionHandle` 中本模块用到的部分（`ctx.sessionPersistence.open()` 的返回物）。 */
export interface PersistedHandleLike {
  readonly header: unknown
  readonly inheritedEventCount: number
  read(offset?: number): Promise<{ readonly events: readonly unknown[]; readonly eventState: string }>
  append(events: readonly unknown[]): Promise<void>
  close(): Promise<void>
}

/** `ctx.sessions.prepare()` 返回的 Session 中本模块用到的部分。 */
export interface SessionLike {
  readonly id: string
  append(type: string, data: unknown, opts?: { surfaceOp?: 'append' }): unknown
  /** 读取从 `offset` 起的事件（dsh `Session.snapshotEvents`）：发布前补写未落盘的尾巴用。 */
  snapshotEvents?(offset: number): readonly unknown[]
}

/** `ctx.sessions.prepare` 的恢复入参（上游 `RestoredSessionOptions`，dsh `core/session/src/types.ts`）。 */
export interface RestoredOptions {
  readonly seed: unknown[]
  readonly meta: unknown
  readonly inheritedEventCount: number
  readonly eventState: string
}

/** 已注册的活跃 agent（`ctx.agents.register` 的入参）。 */
export interface AgentHandleLike {
  readonly id: string
  /** 会话撤下后调用（F052 FR-006）：dsh 0.2.2 起撤下后的 append 抛错，迟到写入由 agent 丢弃并记 debug。 */
  markDetached?(): void
}

/** 由共享层实现的 agent 构造：适配器生命周期挂在这一个函数上。 */
export type AgentFactory = (session: SessionLike, sessionId: string) => AgentHandleLike

/** `ctx.sessionPersistence` 中本模块用到的部分。 */
export interface PersistenceServiceLike {
  open(id: string, access: 'read' | 'write'): Promise<PersistedHandleLike>
}

/** `ctx.sessions` 中本模块用到的部分。 */
export interface SessionsServiceLike {
  prepare(id: string, options: RestoredOptions): SessionLike
  /** 把 prepare 出的会话入库并装上 append 的发布钩子；返回撤下闭包（发 `session/disposed`）。 */
  enter(session: SessionLike): () => void
  /** 发布 `session/created`：此后它的 live 事件才会按会话 id 路由进写句柄。 */
  announce(session: SessionLike): void
}

/** `ctx.agents` 中本模块用到的部分：`register` 返回注销闭包（可能是异步的）。 */
export interface AgentsServiceLike {
  register(agent: AgentHandleLike): (() => Promise<void>) | (() => void)
}

/**
 * 接管所需依赖。
 *
 * `store` 同时是**实例身份**：本模块的进程内状态（写句柄、已注册 agent）以它为键挂载
 * （见文件头第 2 条），因此 `deps` 可以每次调用重建，但 `store` 必须是同一实例。
 */
export interface TakeoverDeps {
  readonly persistence: PersistenceServiceLike
  readonly sessions: SessionsServiceLike
  readonly agents: AgentsServiceLike
  readonly store: OwnedSessionStore
  readonly runtimeId: string
  readonly makeAgent: AgentFactory
  readonly now?: () => number
  readonly log?: (message: string) => void
}

/** 本模块抛出的结构化失败码；调用方按 `error.code` 分支，不解析文案。 */
type TakeoverFailureCode = 'unknown-session' | 'missing-cli-session' | 'claim-conflict'

/** 接管失败：`message` 给人看，`code` 给代码看。 */
class TakeoverError extends Error {
  readonly code: TakeoverFailureCode
  constructor(code: TakeoverFailureCode, message: string) {
    super(message)
    this.name = 'TakeoverError'
    this.code = code
  }
}

/**
 * 显式接管：冷读 → 补闭合 → `sessions.prepare` → `makeAgent` → `agents.register` → store 落 `registered`。
 *
 * 同一实例（`deps.store` 相同）内重复调用是**幂等 no-op**（见文件头第 1 条）。
 * @param deps - 插件实例级依赖。
 * @param sessionId - 目标 dsh session id。
 * @throws `TakeoverError code='unknown-session'` 未知会话；`code='missing-cli-session'` 记录里没有
 *   CLI 侧会话 id（旧记录）——**明确失败，绝不新起一个 CLI 会话**；`code='claim-conflict'`
 *   写所有权被别的进程持有。
 */
export async function takeoverSession(deps: TakeoverDeps, sessionId: string): Promise<void> {
  const state = stateOf(deps)
  if (state.live.has(sessionId)) {
    deps.log?.(`${OWNED_SESSION_DOMAIN}: "${sessionId}" 已在本次实例中接管，幂等跳过（idempotent no-op）`)
    return
  }
  const record = await deps.store.get(sessionId)
  if (record === undefined) {
    throw new TakeoverError('unknown-session', unknownSession(sessionId))
  }
  if (record.cliSessionId === undefined) {
    // 没法 thread/resume / --resume：新起一个 CLI 会话会让用户以为续上了，实际是另一条轨迹。
    throw new TakeoverError(
      'missing-cli-session',
      `${OWNED_SESSION_DOMAIN}: session "${sessionId}" has no recorded CLI session id; `
      + 'refusing to resume it and refusing to start a new CLI session',
    )
  }
  let handle: PersistedHandleLike
  try {
    // 已 claim 则复用；启动 claim 正在取就等同一个（BUG-20261005001），不各开一次撞成 already owned。
    handle = await acquireWrite(deps, sessionId)
  } catch (error: unknown) {
    throw new TakeoverError('claim-conflict', `write ownership conflict on "${sessionId}": ${reasonOf(error)}`)
  }
  const cold = await handle.read(0)
  const closers = turnClosers(cold.events)
  if (closers.length > 0) await handle.append(closers)
  const session = deps.sessions.prepare(sessionId, restoredSessionOptions(handle, cold, closers))
  const agent = deps.makeAgent(session, sessionId)
  // BUG-20261001001（静默失效 #18）：同 dsh agent-loop 的恢复事务——先经写句柄补写未落盘的尾巴（构造期标记
  // 不再经 session/event 发出，否则序号错位），再 enter + announce（否则 live 事件不路由进写句柄，一条不落盘）。
  const storedCount = cold.events.length + closers.length
  const suffix = session.snapshotEvents?.(storedCount) ?? []
  if (suffix.length > 0) await handle.append(suffix)
  const detachSession = deps.sessions.enter(session)
  let dispose: () => Promise<void> | void
  try {
    deps.sessions.announce(session)
    dispose = await deps.agents.register(agent)
  } catch (error: unknown) {
    detachSession()
    agent.markDetached?.()
    throw error
  }
  // 释放：先注销 agent，再撤下会话（发 session/disposed，后端排空并关闭写句柄）；撤下与标记同一同步步骤，之间不会插进写入。
  state.live.set(sessionId, async () => {
    await dispose()
    detachSession()
    agent.markDetached?.()
  })
  await deps.store.markState(sessionId, 'registered', nowOf(deps))
  deps.log?.(
    `${OWNED_SESSION_DOMAIN}: took over "${sessionId}" `
    + `(events=${String(cold.events.length)}, closers=${String(closers.length)})`,
  )
}

/**
 * 该会话是否已经被**本实例**接管（幂等闸的判据；只读，不产生任何副作用）。
 * @param deps - 与 `takeoverSession` 同一份依赖（按 `deps.store` 认实例）。
 * @param sessionId - dsh session id。
 */
export function isSessionTakenOver(deps: TakeoverDeps, sessionId: string): boolean {
  return stateOf(deps).live.has(sessionId)
}

/**
 * 释放一个会话（进程退出 / 插件卸载路径）：注销 agent → 关闭写句柄 → 记录置 `released`。
 *
 * 先注销 agent 再关句柄：反过来的话 dsh 会继续驱动一个已失去写所有权的 agent（不变量 1）。
 * 幂等：重复调用只保证记录是 `released`。
 * @param deps - 插件实例级依赖。
 * @param sessionId - 目标 dsh session id。
 * @throws `TakeoverError code='unknown-session'` 未知会话（不得凭空写一条 released 记录）。
 */
export async function releaseSession(deps: TakeoverDeps, sessionId: string): Promise<void> {
  if (await deps.store.get(sessionId) === undefined) {
    throw new TakeoverError('unknown-session', unknownSession(sessionId))
  }
  const state = stateOf(deps)
  const dispose = state.live.get(sessionId)
  state.live.delete(sessionId)
  if (dispose !== undefined) await dispose()
  const handle = state.handles.get(sessionId)
  state.handles.delete(sessionId)
  if (handle !== undefined) await handle.close()
  await deps.store.markState(sessionId, 'released', nowOf(deps))
  deps.log?.(`${OWNED_SESSION_DOMAIN}: released "${sessionId}"（注销 agent、关闭写句柄、记录置 released）`)
}

