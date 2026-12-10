/**
 * BUG-20260929011 — 成员进程退出后同一实例内续派：原地复活，不走接管。
 *
 * 进程退出（空闲回收、被结束、崩溃）后，agent 照旧注册在 dsh、会话照旧在会话表、写句柄照旧在手；续派时只按
 * `cliSessionId` 续接一个新的 CLI 进程，换进原 agent 并重起事件泵。
 *
 * 不能先释放再接管：释放写句柄的空档里，浏览器只要按会话 id 查一次（轨迹副栏等），dsh 的 session-controller
 * 发现没有活 agent 就走自带恢复（`agents.resume` 取写句柄），把成员会话接成 dsh 自己的 agent——之后接管撞上写句柄，
 * 换新会话丢上下文。负载下浏览器的查询先到，所以表现为偶发。
 * @module @qiaozhi/orkest-executor-shared/member-revive
 */
import { ExecutorServiceError, type TakeoverOptions } from '@qiaozhi/orkest-contracts'

import type { OwnedSessionRecord } from './owned-session.ts'
import type { ExecutorSession } from './types.ts'

/** 复活所需的依赖（全部由注册表注入）。 */
export interface ReviveDeps {
  /** 所有权记录（`cliSessionId` 是续接 CLI 会话的唯一来源）。 */
  readonly record: (sessionId: string) => Promise<OwnedSessionRecord | undefined>
  /** 按记录续接 CLI 会话（会拉起进程；与重启接管同一入口）。`opts` 带本次交付的审批档（F018 IR-004）。 */
  readonly open: (record: OwnedSessionRecord, opts?: TakeoverOptions) => Promise<ExecutorSession>
  /** 拉起失败：清掉该会话在本层的宿主工具路由。 */
  readonly abandoned: (sessionId: string) => void
  /** 把新执行器换进原 agent 并重起事件泵。 */
  readonly swap: (sessionId: string, opened: ExecutorSession) => void
  readonly log?: (message: string) => void
}

/**
 * 造一个复活函数：同一会话的并发调用合流（各跑一遍就是两个 CLI 进程，其中一个无人持有）。
 *
 * 合流时**档位以先到者为准**（F018 design §4）：进程只拉起一次，后到者的档位不同也不再拉起——它记日志，
 * Core 拿 `launch_approval_tier` 与本次档位比对，提示「当前进程仍按旧策略」（design §5.5）。
 * @param deps - 记录查询、续接拉起与换入。
 * @returns 复活函数；记录缺 `cliSessionId` 时以 `unknown_session` 拒绝、不起进程。
 */
export function createReviver(deps: ReviveDeps): (sessionId: string, opts?: TakeoverOptions) => Promise<void> {
  const inFlight = new Map<string, { readonly promise: Promise<void>; readonly opts: TakeoverOptions | undefined }>()
  const once = async (sessionId: string, opts: TakeoverOptions | undefined): Promise<void> => {
    const record = await deps.record(sessionId)
    if (record?.cliSessionId === undefined) {
      throw new ExecutorServiceError({ code: 'unknown_session', message: `会话 ${sessionId} 的所有权记录缺 cliSessionId：无 CLI 会话可续，不复活（不会新起一个空会话）` })
    }
    let opened: ExecutorSession
    try {
      opened = await deps.open(record, opts)
    } catch (error) {
      deps.abandoned(sessionId)
      throw error
    }
    try {
      deps.swap(sessionId, opened)
    } catch (error) {
      await opened.dispose().catch(() => undefined)
      throw error
    }
  }
  return (sessionId, opts) => {
    const flying = inFlight.get(sessionId)
    if (flying !== undefined) {
      if (flying.opts?.approvalTier !== opts?.approvalTier) {
        deps.log?.(`[orkest] 会话 ${sessionId} 并发复活合流：按先到者的审批档（${String(flying.opts?.approvalTier ?? '记录值')}）拉起，后到的 ${String(opts?.approvalTier ?? '记录值')} 不另起进程`)
      }
      return flying.promise
    }
    const promise = once(sessionId, opts).finally(() => { inFlight.delete(sessionId) })
    inFlight.set(sessionId, { promise, opts })
    return promise
  }
}
