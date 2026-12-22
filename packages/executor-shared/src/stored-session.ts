/**
 * 会话持久化的绑定与所有权落盘（FR-006 / DR-001）。
 *
 * 独立成文件的理由：这两件事是**会话能不能被接管**的全部前提，和会话表、事件泵没有关系；
 * 混在编排类里会让「绑定失败必须发生在任何副作用之前」这条顺序被其它逻辑淹没
 * （检视 F002-CODE-013 拆分的一部分）。
 */

import { ExecutorServiceError, executorFailure, type ApprovalTier, type ExecutorId, type TakeoverOptions } from '@qiaozhi/orkest-contracts'

import type { LiveNumber } from './live.ts'
import type { SessionAppendLike } from './agent.ts'
import { newOwnedSession } from './owned-session.ts'
import type { OwnedSessionRecord, OwnedSessionStore } from './owned-session.ts'

/** 存储句柄中本模块用到的部分。 */
export interface StoredSessionHandleLike {
  /** 回填 seed 事件（create 之前就存在、不经过 live 路由的那些）。 */
  append(events: readonly unknown[]): Promise<void>
  flush(): Promise<void>
  close(): Promise<void>
}

/** 会话持久化服务的最小结构视图（只用到 create）。 */
export interface StoredSessionBinder {
  create(header: unknown, options?: { inheritedEventCount?: number }): Promise<StoredSessionHandleLike>
  /**
   * 让全部写句柄落盘（上游 `SessionPersistence.flush()`：append 只是尽力而为，flush resolve 才保证挺过
   * 崩溃）。F003 T037 ③ 用它保证锚点先于交付落盘；新起会话与接管会话都经同一个服务，一处覆盖两条路径。
   */
  flush?(): Promise<void>
}

/** dsh 侧依赖（结构最小视图：单测可用假实现）。 */
export interface RegistryDeps {
  /** 回收动词的等待上限（测试注入；缺省 `RECYCLE_WAIT_MS`）。 */
  readonly recycleWaitMs?: number
  /** F014 T019：成员事件（状态、轮次结束）发布后回调（运行时页的成员进程状态推送）；缺省不通知。 */
  readonly onMemberActivity?: () => void
  readonly runtimeId: string
  readonly parentCtx: unknown
  readonly agents: { register(agent: unknown): (() => Promise<void>) | (() => void) }
  readonly sessions: { create(id: string, options?: { meta?: { cwd?: string } }): SessionAppendLike }
  readonly store: OwnedSessionStore
  /**
   * 显式接管（由 takeover 入口提供，避免本层依赖 dsh 持久化细节）。`opts` 原样透传到拉起进程那一步
   *（F018 IR-004：跨实例分支 `startup-claim.ts` → `takeover-runner.ts` → `openForTakeover`）。
   */
  readonly takeover?: (sessionId: string, opts?: TakeoverOptions) => Promise<void>
  /** 释放一个会话的资源（关闭写句柄并置 `released`）；由 takeover.ts 提供。 */
  readonly releaseSession?: (sessionId: string) => Promise<void>
  /**
   * 会话持久化（`ctx.sessionPersistence`）。
   *
   * **必须有**：dsh 只为 agent-loop 自己创建的会话建持久化句柄；Orkest 的执行器
   * agent 走的是路径①，如果不自己 `create(header)`，会话永远不会落盘，
   * 「重启后接管」（FR-006 / AC-005）就没有对象可接管——真实 profile 实测发现的缺口。
   */
  readonly persistence?: StoredSessionBinder
  readonly now?: () => number
  readonly newId?: () => string
  readonly log?: (message: string) => void
  /** 调试级日志（成员 agent 丢弃会话撤下后的迟到写入时记在这里，F052 FR-006）。 */
  readonly debug?: (message: string) => void
  /** 等待单个执行器 `probe()` 的上限（毫秒，F033 FR-016；缺省 20 秒）。 */
  readonly probeTimeoutMs?: LiveNumber
  /** F033 FR-012：单个适配器 dispose 的等待上限（毫秒，缺省 2000；测试用）。 */
  readonly disposeTimeoutMs?: number
  /** F033 FR-012：`releaseAll` 的总等待上限（毫秒，缺省 3000；测试用）。 */
  readonly releaseAllTimeoutMs?: number
}

/**
 * 给会话绑一个持久化写句柄（live 事件会经 `session/event` 自动路由进它）。
 *
 * - 域里没有 `sessionPersistence`：记一条可读告警并**降级**（会话不落盘，接管不可用），
 *   不阻断执行——但绝不静默，因为这意味着 FR-006 的能力缺失；
 * - `create()` 失败：按结构化失败抛出，调用方看到的是「会话无法持久化」而不是一个假成功。
 * @param deps - 只用到 `persistence` 与 `log`。
 * @param sessionId - dsh session id。
 * @param session - 刚创建的会话（需要 header）。
 * @returns 写句柄；无持久化服务或缺 header 时返回 `undefined`（已记日志）。
 */
export async function bindStoredSession(
  deps: Pick<RegistryDeps, 'persistence' | 'log'>,
  sessionId: string,
  session: SessionAppendLike,
): Promise<StoredSessionHandleLike | undefined> {
  const persistence = deps.persistence
  if (persistence === undefined) {
    deps.log?.('[orkest] 本 profile 没有 sessionPersistence：会话不会落盘，重启接管不可用（降级）')
    return undefined
  }
  if (session.header === undefined) {
    deps.log?.(`[orkest] 会话 ${sessionId} 没有 header：无法绑定持久化句柄（降级）`)
    return undefined
  }
  try {
    const handle = await persistence.create(session.header)
    // 回填构造期 seed：agent-loop 走的是「先 create 句柄再 publish」，我们用的是
    // `sessions.create()`（publish 已经发生），所以必须把已有事件补进句柄，
    // 否则 live 路由的 seq 从 3 开始、writer 期望从 0 开始（实测报错）。
    const prefix = session.snapshotEvents?.(0) ?? []
    if (prefix.length > 0) await handle.append(prefix)
    return handle
  } catch (error) {
    throw new ExecutorServiceError({
      code: 'protocol',
      message: `会话 ${sessionId} 持久化失败，拒绝在无法落盘的情况下启动执行：${executorFailure(error).message}`,
      details: { sessionId },
    })
  }
}

/**
 * 落一条所有权记录（重启后的 claim / takeover 全靠它）。
 * @param deps - 只用到 `store` 与 `runtimeId`。
 * @param now - 时钟。
 * @param sessionId - dsh session id。
 * @param executorId - 适配器 id。
 * @param state - 记录状态。
 * @param cliSessionId - CLI 侧会话 id（还不知道时省略，不写空串、不写假 id）。
 * @param workspace - 启动请求的工作目录（F007 DR-001）：新记录写入，已有记录不改写。
 * @param launchApprovalTier - 本次拉起实际用的审批档（F018）：每次拉起都覆盖写入。
 * @param launchMajor - 本次拉起所按的 CLI 主版本（F040 FR-008；适配器给出才写）。
 */
export async function persistOwnership(
  deps: Pick<RegistryDeps, 'store' | 'runtimeId'>,
  now: () => number,
  sessionId: string,
  executorId: ExecutorId,
  state: OwnedSessionRecord['state'],
  cliSessionId?: string,
  workspace?: string,
  launchApprovalTier?: ApprovalTier,
  launchMajor?: number,
  lifecycleGeneration?: number,
): Promise<void> {
  const at = now()
  // 适配器在受理时可能还拿不到 CLI 侧会话 id（claude 的 session id 只在 system:init
  // 之后才出现），此时必须按「还不知道」处理：写空串会被 schema 拒绝（min 1），
  // 而写一个假 id 会让重启接管去 resume 一个不存在的会话。
  const known = cliSessionId !== undefined && cliSessionId.length > 0 ? cliSessionId : undefined
  const existing = await deps.store.get(sessionId)
  const base = existing ?? newOwnedSession(sessionId, executorId, deps.runtimeId, at, known, workspace)
  const gen = lifecycleGeneration ?? existing?.lifecycle_generation
  await deps.store.upsert({
    ...base,
    state,
    lastObservedAt: at,
    ...(known === undefined ? {} : { cliSessionId: known }),
    ...(launchApprovalTier === undefined ? {} : { launch_approval_tier: launchApprovalTier }),
    ...(launchMajor === undefined ? {} : { launch_major: launchMajor }),
    ...(gen === undefined ? {} : { lifecycle_generation: gen }),
  })
}

/**
 * 接管 / 复活拉起进程后写入实际档位（F018 design §3 `launch_approval_tier`）。现读现写：记录里的 `cliSessionId`
 * 可能在拉起期间被补记过，不能用拉起前读到的旧副本覆盖。
 * @param deps - 只用到 `store` 与 `log`。
 * @param now - 时钟。
 * @param sessionId - dsh session id。
 * @param tier - 本次拉起实际用的档位。
 * @param launchMajor - 本次拉起所按的 CLI 主版本（F040 FR-008；适配器给出才写）。
 * @throws 存储写失败时原样抛出（调用方收掉刚拉起的进程：启动档没记下，Core 的「仍按旧策略」比对会失真）。
 */
export async function recordLaunchTier(
  deps: Pick<RegistryDeps, 'store' | 'log'>,
  now: () => number,
  sessionId: string,
  tier: ApprovalTier,
  launchMajor?: number,
): Promise<void> {
  const record = await deps.store.get(sessionId)
  if (record === undefined) {
    // 两条接管分支都先读记录再拉起，走到这里只可能是直接调用 openForTakeover 的用例；不凭空建记录。
    deps.log?.(`[orkest] 会话 ${sessionId} 没有所有权记录：启动档 ${tier} 未记录`)
    return
  }
  if (record.launch_approval_tier === tier && (launchMajor === undefined || record.launch_major === launchMajor)) return
  await deps.store.upsert({ ...record, launch_approval_tier: tier, ...(launchMajor === undefined ? {} : { launch_major: launchMajor }), lastObservedAt: now() })
}

/**
 * 补记 CLI 侧会话 id（失败只记日志：它是恢复用的元数据，不该打断正在跑的轮次）。
 * @param deps - 只用到 `store` 与 `log`。
 * @param now - 时钟。
 * @param sessionId - dsh session id。
 * @param cliSessionId - 适配器报出的 CLI 侧会话 id。
 */
export async function rememberCliSession(
  deps: Pick<RegistryDeps, 'store' | 'log'>,
  now: () => number,
  sessionId: string,
  cliSessionId: string,
): Promise<void> {
  try {
    const record = await deps.store.get(sessionId)
    if (record === undefined || record.cliSessionId === cliSessionId) return
    await deps.store.upsert({ ...record, cliSessionId, lastObservedAt: now() })
  } catch (error) {
    deps.log?.(`[orkest] 补记 cliSessionId 失败（${sessionId}）：${String(error)}`)
  }
}
