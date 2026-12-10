/**
 * 显式接管的入口编排（FR-006 / AC-005）。
 *
 * 从 `index.ts` 抽出来的原因不是好看，而是**顺序**：原来的写法先 `adapter.open()`
 * 拉起一个真实 CLI 会话，再进 `takeoverSession()` 的幂等闸——于是重复接管（和并发接管）
 * 在闸前就已经多起了一个进程，第二个进程没人持有、也没人关，直接泄漏
 * （检视 F002-CODE-007）。这里把闸提到副作用之前，并让同一会话的并发接管合流。
 */

import type { TakeoverOptions } from '@qiaozhi/orkest-contracts'

import type { OwnedSessionRecord } from './owned-session.ts'
import type { ExecutorSession } from './types.ts'

/** 接管入口的依赖（全部可假造，便于把顺序本身写成用例）。 */
export interface TakeoverRunnerDeps {
  /** 所有权记录（没有记录＝不是 Orkest 拥有的会话，拒绝接管）。 */
  readonly record: (sessionId: string) => Promise<OwnedSessionRecord | undefined>
  /** 该会话是否**已经**被本实例接管（幂等闸：命中即 no-op，且不得产生副作用）。 */
  readonly alreadyTakenOver: (sessionId: string) => boolean
  /** 按记录续接一个 CLI 会话（真正的副作用：会拉起进程）。`opts` 原样透传（F018 IR-004：审批档）。 */
  readonly open: (record: OwnedSessionRecord & { readonly cliSessionId: string }, opts?: TakeoverOptions) => Promise<ExecutorSession>
  /** 四步接管（注册 agent、补闭合轮次、置 registered…）。 */
  readonly attach: (sessionId: string, opened: ExecutorSession) => Promise<void>
  /** 接管失败（open 或挂载抛错）：该会话已不在手里，清掉它在本层的路由状态（F005-CODE-015）。 */
  readonly abandoned?: (sessionId: string) => void
  readonly log?: (message: string) => void
}

/**
 * 造一个接管函数：重复调用是幂等 no-op，并发调用合流到同一个在途操作（档位以先到者为准，同 `member-revive.ts`）。
 * @param deps - 记录查询、幂等闸、会话续接与四步接管。
 */
export function createTakeoverRunner(deps: TakeoverRunnerDeps): (sessionId: string, opts?: TakeoverOptions) => Promise<void> {
  const inFlight = new Map<string, { readonly promise: Promise<void>; readonly opts: TakeoverOptions | undefined }>()

  const once = async (sessionId: string, opts: TakeoverOptions | undefined): Promise<void> => {
    // 闸一：已接管 → 直接返回。**必须在 open 之前**，否则每次重复接管都多一个进程。
    if (deps.alreadyTakenOver(sessionId)) {
      deps.log?.(`[orkest] 会话 ${sessionId} 已在本进程接管，幂等跳过（不重复拉起 CLI）`)
      return
    }
    const record = await deps.record(sessionId)
    if (record === undefined) {
      throw new Error(`会话不在 Orkest 的所有权记录里：${sessionId}（拒绝接管未拥有的会话）`)
    }
    // 缺 CLI 侧会话 id 时**不得**先起进程：否则「不新起会话」这条不变量会在
    // 拿到结构化失败之前就被破坏（接管失败必须留下零副作用）。
    if (record.cliSessionId === undefined) {
      throw new Error(`会话 ${sessionId} 的所有权记录缺 cliSessionId：无 CLI 会话可续，拒绝接管（不会新起一个空会话）`)
    }
    // 闸二：await 之后再查一次。第一次查询与这里之间有 await，期间可能已被别人接管。
    if (deps.alreadyTakenOver(sessionId)) {
      deps.log?.(`[orkest] 会话 ${sessionId} 在本次接管准备期间已被接管，幂等跳过`)
      return
    }
    let opened: ExecutorSession
    try {
      opened = await deps.open(record as OwnedSessionRecord & { readonly cliSessionId: string }, opts)
    } catch (error) {
      deps.abandoned?.(sessionId)
      throw error
    }
    try {
      await deps.attach(sessionId, opened)
    } catch (error) {
      await opened.dispose().catch(() => undefined)
      deps.abandoned?.(sessionId)
      throw error
    }
  }

  return async (sessionId: string, opts?: TakeoverOptions): Promise<void> => {
    const flying = inFlight.get(sessionId)
    // 并发接管合流：两个调用各跑一遍就是两个 CLI 进程，其中一个必然无人持有。
    if (flying !== undefined) {
      if (flying.opts?.approvalTier !== opts?.approvalTier) {
        deps.log?.(`[orkest] 会话 ${sessionId} 并发接管合流：按先到者的审批档（${String(flying.opts?.approvalTier ?? '记录值')}）拉起，后到的 ${String(opts?.approvalTier ?? '记录值')} 不另起进程`)
      }
      return flying.promise
    }
    const promise = once(sessionId, opts)
    inFlight.set(sessionId, { promise, opts })
    try {
      await promise
    } finally {
      inFlight.delete(sessionId)
    }
  }
}
