/**
 * F033 T034（`FR-011`，design §2「实例锁」）— 执行器接管的实例锁前置条件。
 *
 * 锁服务是 core-storage 提供的 `orkestInstanceLock`，这里只按结构使用（不 value-import 别的插件，静默失效 #5）：
 * 服务在时以它为准，拿不到锁就不 claim、不接管；服务不在（未装 core-storage）时维持现状。
 */
import type { TakeoverOptions } from '@qiaozhi/orkest-contracts'

import type { ClaimOutcome } from './takeover.ts'

/** `orkestInstanceLock` 的最小面。 */
export interface InstanceLockLike {
  acquire(): Promise<{ readonly ok: true } | { readonly ok: false; readonly message: string }>
  /** 有上限地等锁（重叠重启：旧实例退出慢于新实例启动）；旧版锁服务没有它时只取一次。 */
  acquireWithin?(options: { readonly signal?: AbortSignal }): Promise<{ readonly ok: true } | { readonly ok: false; readonly message: string }>
}

export type GatedClaim =
  | { readonly kind: 'claimed'; readonly outcomes: readonly ClaimOutcome[] }
  | { readonly kind: 'locked'; readonly message: string }
  | { readonly kind: 'failed'; readonly reason: string }

const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/** 启动 claim：先取锁，拿到（或没有锁服务）才 claim；被拒时有上限地等锁（重叠重启），等满仍被拒才跳过。 */
export async function claimUnderLock(deps: {
  readonly lock: () => InstanceLockLike | undefined
  readonly claim: () => Promise<readonly ClaimOutcome[]>
  readonly log: (message: string) => void
  /** 卸载时中止等锁。 */
  readonly signal?: AbortSignal
}): Promise<GatedClaim> {
  const lock = deps.lock()
  if (lock !== undefined) {
    let acquired: Awaited<ReturnType<InstanceLockLike['acquire']>>
    try {
      acquired = await lock.acquire()
      if (!acquired.ok && lock.acquireWithin !== undefined && deps.signal?.aborted !== true) {
        deps.log(`[orkest] 启动接管等待实例锁：${acquired.message}`)
        acquired = await lock.acquireWithin(deps.signal === undefined ? {} : { signal: deps.signal })
      }
    } catch (error) {
      const reason = reasonOf(error)
      deps.log(`[orkest] 启动接管跳过：取实例锁失败（${reason}）`)
      return { kind: 'failed', reason }
    }
    if (!acquired.ok) {
      deps.log(`[orkest] 启动接管跳过，不接管任何执行器会话：${acquired.message}`)
      return { kind: 'locked', message: acquired.message }
    }
  }
  return { kind: 'claimed', outcomes: await deps.claim() }
}

/**
 * 显式接管（`/orkest-takeover`、Core 对账）同样以持锁为前提：拿不到锁即拒绝，不调用底层接管（不拉起 CLI）。
 * `opts`（F018 IR-004 的审批档）原样透传给底层接管。
 */
export function guardTakeoverWithLock(
  takeover: (sessionId: string, opts?: TakeoverOptions) => Promise<void>,
  lock: () => InstanceLockLike | undefined,
): (sessionId: string, opts?: TakeoverOptions) => Promise<void> {
  return async (sessionId, opts) => {
    const current = lock()
    if (current !== undefined) {
      const acquired = await current.acquire()
      if (!acquired.ok) throw new Error(`拒绝接管会话 ${sessionId}：${acquired.message}`)
    }
    await takeover(sessionId, opts)
  }
}

/** dsh 的宿主就绪信号（`appReady`）的最小面。 */
export interface AppReadyLike {
  onReady(listener: () => void): () => void
}

/**
 * F033 T032（FR-010）：把启动接管推迟到宿主就绪之后——宿主启动失败（端口冲突等）时 `appReady` 不提交，就不接管。
 * 没有 `appReady`（单测、旅程）立即执行。返回退订函数：调用方在卸载时调用，就绪前卸载即不再执行。
 */
export function afterAppReady(appReady: AppReadyLike | undefined, run: () => void): () => void {
  if (appReady === undefined) {
    run()
    return () => {}
  }
  return appReady.onReady(run)
}

/**
 * F033-CODE-004：启动 claim 的时点。claim 只取写所有权（不拉起 CLI、不注册 agent），以持锁为前提；锁服务一可用就执行，
 * **不等 `appReady`**——dsh 的 Web 服务在 `boot()` 途中就开始监听，`appReady` 要到 boot 完成才提交
 * （`apps/cli/src/profile-boot.ts`），这段时间里重连的浏览器发起的会话查询可能触发 dsh 自带恢复，抢先以写方式打开会话。
 * 真正的接管（拉起 CLI、注册 agent）仍由宿主就绪后的 Core 对账触发（FR-010）。
 * 没有锁服务（未装 core-storage）时维持现状：宿主就绪后不带锁 claim。只执行一次；返回退订函数。
 */
export function scheduleStartupClaim(deps: {
  /** 锁服务可用时回调（宿主侧用 `ctx.inject(['orkestInstanceLock'], …)`）；返回退订。 */
  readonly onLockService: (run: () => void) => () => void
  readonly hasLockService: () => boolean
  readonly appReady: AppReadyLike | undefined
  readonly run: () => void
}): () => void {
  let done = false
  const once = (): void => {
    if (done) return
    done = true
    deps.run()
  }
  const offLock = deps.onLockService(once)
  const offReady = afterAppReady(deps.appReady, () => { if (!deps.hasLockService()) once() })
  return () => { offLock(); offReady() }
}
