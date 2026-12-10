/**
 * 启动 claim（F003 T037 ⑤）：只取写所有权、不读日志、不注册 agent（从 takeover.ts 拆出，单文件守 350 行；
 * takeover.ts 原样 re-export，调用方 import 路径不变）。
 *
 * BUG-20261005001：claim 撞上「already owned by an active write handle」时退避重试——旧实例退出慢于新实例启动，
 * 它的内核锁要几秒才放；本进程内与对账接管并发则由 `acquireWrite` 合流。到上限仍失败才 fail loud。
 * @module @qiaozhi/orkest-executor-shared/claim
 */
import { OWNED_SESSION_DOMAIN, type OwnedSessionRecord } from './owned-session.ts'
import type { PersistedHandleLike, TakeoverDeps } from './takeover.ts'
import { acquireWrite, nowOf, reasonOf, stateOf, unknownSession } from './takeover-state.ts'

/** 单个会话的 claim 结果；失败必须带可读原因（不得静默跳过）。 */
export interface ClaimOutcome {
  readonly sessionId: string
  readonly state: 'claimed' | 'failed'
  readonly reason?: string
  /** 失败原因是写所有权被占（可重试）；未知会话、记录写失败等不重试。 */
  readonly conflict?: true
}

/** 写所有权被另一个持有者占着（上游 `SessionAlreadyOwnedError`；按名或上游措辞认，测试替身只给措辞）。 */
function isOwnershipConflict(error: unknown): boolean {
  return error instanceof Error && (error.name === 'SessionAlreadyOwnedError' || /already owned/i.test(error.message))
}

/** 启动 claim 撞写所有权后的退避重试间隔（毫秒），合计约一分钟。 */
export const CLAIM_RETRY_DELAYS_MS: readonly number[] = [1000, 2000, 4000, 8000, 15_000, 30_000]

/**
 * 启动时批量 claim：对每个 `state !== 'released'` 的记录取写所有权。
 *
 * 单个会话失败**不影响**其它会话（批量场景必须继续），但失败会进结果、进日志，绝不静默跳过。
 * @param deps - 插件实例级依赖。
 * @param executorIdOf - 记录 → 生效 executor id 的投影（调用方持有 adapter 注册表，本模块不猜）。
 *   投影抛错时该会话落 `failed` 并带原因，其余会话继续。
 * @returns 每个被处理会话的结果，顺序与 store 顺序一致。
 */
export async function claimOwnedSessions(
  deps: TakeoverDeps,
  executorIdOf: (record: OwnedSessionRecord) => string,
  onListed?: (sessionIds: readonly string[]) => void,
): Promise<readonly ClaimOutcome[]> {
  const outcomes: ClaimOutcome[] = []
  // F003 T037 ⑤（Round 2 裁决记录 #1）：released 的历史会话也 claim。正常退出会 releaseAll，
  // 若启动时跳过它们，隔天打开时这些会话没有任何写句柄持有者，dsh stock resume 就能接管。
  const records = await deps.store.list()
  onListed?.(records.map(r => r.sessionId))
  for (const record of records) {
    let executorId: string
    try {
      executorId = executorIdOf(record)
      if (executorId.length === 0) throw new Error('executorIdOf returned an empty executor id')
    } catch (error: unknown) {
      const reason = `executorIdOf failed for "${record.sessionId}": ${reasonOf(error)}`
      deps.log?.(`${OWNED_SESSION_DOMAIN}: claim failed: ${reason}`)
      outcomes.push({ sessionId: record.sessionId, state: 'failed', reason })
      continue
    }
    outcomes.push(await claimOne(deps, record.sessionId, executorId))
  }
  return outcomes
}

/**
 * 显式 claim 一个会话（`state === 'released'` 也允许：这是释放后的唯一回程，启动批量 claim 不碰它）。
 * @param deps - 插件实例级依赖。
 * @param sessionId - 目标 dsh session id。
 * @returns claim 结果；未知会话落 `failed`。
 */
export async function claimSession(deps: TakeoverDeps, sessionId: string): Promise<ClaimOutcome> {
  const record = await deps.store.get(sessionId)
  if (record === undefined) return { sessionId, state: 'failed', reason: unknownSession(sessionId) }
  return claimOne(deps, sessionId, record.executorId)
}

/** claim 的唯一实现：只取写所有权、不读日志；失败绝不改写已有记录。 */
async function claimOne(deps: TakeoverDeps, sessionId: string, executorId: string): Promise<ClaimOutcome> {
  const state = stateOf(deps)
  if (state.handles.has(sessionId)) return { sessionId, state: 'claimed' }
  const record = await deps.store.get(sessionId)
  if (record === undefined) return { sessionId, state: 'failed', reason: unknownSession(sessionId) }
  let handle: PersistedHandleLike
  try {
    // 排他闸：另一个进程已持有时上游以 already-owned 拒绝——这就是「两个进程同时接管」的明确失败。
    handle = await acquireWrite(deps, sessionId)
  } catch (error: unknown) {
    // F036：只有写所有权被占（上游 `SessionAlreadyOwnedError`）才值得退避重试；会话文件不存在等别的失败重试也不会好，
    // 而启动门控要等重试结算才让 Web 监听——当冲突重试会让宿主白等约一分钟才可用。
    if (!isOwnershipConflict(error)) {
      const reason = `cannot open "${sessionId}" for write: ${reasonOf(error)}`
      deps.log?.(`${OWNED_SESSION_DOMAIN}: claim failed: ${reason}`)
      return { sessionId, state: 'failed', reason }
    }
    const reason = `write ownership conflict on "${sessionId}": ${reasonOf(error)}`
    deps.log?.(`${OWNED_SESSION_DOMAIN}: claim failed: ${reason}`)
    return { sessionId, state: 'failed', reason, conflict: true }
  }
  // 与对账接管合流时，接管可能已经拿这个句柄注册完：记录已是 registered，不得改回 claimed。
  if (state.live.has(sessionId)) return { sessionId, state: 'claimed' }
  try {
    // claimed = 「本进程持有写所有权、尚未注册 agent」；createdAt 保持不变（历史事实）。
    await deps.store.upsert({
      ...record,
      executorId,
      runtimeId: deps.runtimeId,
      state: 'claimed',
      lastObservedAt: nowOf(deps),
    })
  } catch (error: unknown) {
    if (!state.live.has(sessionId)) {
      state.handles.delete(sessionId)
      await handle.close().catch(() => undefined)
    }
    const reason = `ownership record for "${sessionId}" was not updated: ${reasonOf(error)}`
    deps.log?.(`${OWNED_SESSION_DOMAIN}: claim failed: ${reason}`)
    return { sessionId, state: 'failed', reason }
  }
  deps.log?.(`${OWNED_SESSION_DOMAIN}: claimed "${sessionId}" for executor "${executorId}" on runtime "${deps.runtimeId}"`)
  return { sessionId, state: 'claimed' }
}

/**
 * 插件激活即 claim（F003 T037 ⑤）：对全部 OwnedSession（含 `released`）只取写所有权、不注册 agent，
 * 不受 `takeoverOnBoot` 门控。从这一刻起 dsh 的 stock resume 取写句柄会被明确拒绝（system-design §3.5
 * 会话所有权不变量）。单个会话失败只让它失败（fail loud 进日志），不抛、不阻塞激活。
 * @param deps - 插件实例级依赖（`makeAgent` 不会被调用）。
 * @returns 每个会话的 claim 结论。
 */
export async function claimOnActivation(deps: TakeoverDeps, onListed?: (sessionIds: readonly string[]) => void): Promise<readonly ClaimOutcome[]> {
  return claimOwnedSessions(deps, record => record.executorId, onListed)
}

/**
 * F036 FR-002：记下启动 claim 的结论——`failed` 计入（带原因），`claimed` 清除；本实例已持有写句柄的会话不计入
 * （期间接管已取到，失败结论过时）。整轮 `locked` 不经这里（实例级状态由 F033 呈现）。
 */
export function recordClaimOutcomes(deps: Pick<TakeoverDeps, 'store'>, outcomes: readonly ClaimOutcome[]): void {
  const state = stateOf(deps)
  for (const outcome of outcomes) {
    if (outcome.state === 'claimed' || state.handles.has(outcome.sessionId)) state.claimFailures.delete(outcome.sessionId)
    else state.claimFailures.set(outcome.sessionId, outcome.reason ?? '启动接管失败（原因未知）')
  }
}

/** F036 FR-002：某会话启动接管的最终失败事实；没有失败或之后已取到写句柄时为 undefined。 */
export function startupClaimFailureOf(deps: Pick<TakeoverDeps, 'store'>, sessionId: string): { readonly reason: string } | undefined {
  const reason = stateOf(deps).claimFailures.get(sessionId)
  return reason === undefined ? undefined : { reason }
}

/**
 * 对写所有权被占的 claim 退避重试（BUG-20261005001）；到上限仍被占用则 fail loud。
 * @param deps - 插件实例级依赖。
 * @param outcomes - 首轮 claim 的结论（只重试 `conflict` 的那些）。
 * @param options - 间隔、等待函数（测试注入）与中止信号（插件卸载时停止）。
 * @returns 被重试会话的最终结论。
 */
export async function retryConflictedClaims(
  deps: TakeoverDeps,
  outcomes: readonly ClaimOutcome[],
  options: { readonly delays?: readonly number[]; readonly sleep?: (ms: number) => Promise<void>; readonly signal?: AbortSignal } = {},
): Promise<readonly ClaimOutcome[]> {
  const sleep = options.sleep ?? (ms => new Promise<void>(resolve => { setTimeout(resolve, ms).unref?.() }))
  const aborted = (): boolean => options.signal?.aborted === true
  let pending = outcomes.filter(o => o.state === 'failed' && o.conflict === true)
  const settled: ClaimOutcome[] = []
  for (const delay of options.delays ?? CLAIM_RETRY_DELAYS_MS) {
    if (pending.length === 0 || aborted()) break
    await sleep(delay)
    if (aborted()) break
    const next: ClaimOutcome[] = []
    for (const outcome of pending) {
      // F033-CODE-041：逐会话前查中止——卸载后不再取写句柄（否则句柄残留到进程退出）；没轮到的照旧算未接上。
      if (aborted()) { next.push(outcome); continue }
      const retried = await claimSession(deps, outcome.sessionId)
      if (retried.state === 'claimed') settled.push(retried)
      else next.push(retried)
    }
    pending = next
  }
  for (const outcome of pending) {
    deps.log?.(`${OWNED_SESSION_DOMAIN}: claim still failing after retries — 写所有权仍在本实例之外（可能有另一个 dsh 实例在用同一 profile 的数据根）；续派该成员时由接管再取，取不到即换新会话：${outcome.reason ?? ''}`)
  }
  return [...settled, ...pending]
}
