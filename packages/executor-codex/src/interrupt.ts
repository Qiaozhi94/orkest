/**
 * `turn/interrupt` 的竞态重试（T103 真机实测）。
 *
 * app-server 要到自己发出 `turn/started` 之后才认一个轮次「活动」，而 `turn/start` 的
 * 应答早就给了 turnId。窗口内 interrupt 回 -32600 `no active turn to interrupt`——用户
 * 刚派完工就点停止正好落在这里。单独成文件是为了把「重试到什么时候为止」这条判据
 * 与会话状态机分开看（检视 F002-CODE-013 的同类纪律：一个文件一件事）。
 */

import { serviceError } from './errors.ts'
import { CODEX_TIMEOUTS } from './protocol.ts'

/** app-server 的「轮次尚未就绪 / 已不在飞」应答。 */
export function isTurnNotActive(error: unknown): boolean {
  return error instanceof Error && /no active turn to interrupt/iu.test(error.message)
}

/** 重试节拍。 */
function sleep(ms: number): Promise<void> {
  return new Promise(resolve => { setTimeout(resolve, ms) })
}

/** 中断一轮所需的协作者（全部由会话注入，便于单测直接驱动）。 */
export interface InterruptDeps {
  /** 发一次 `turn/interrupt`（失败抛结构化错误）。 */
  readonly interrupt: () => Promise<void>
  /** 当前活动轮次；与开始时不同即「轮次已经自己结束」。 */
  readonly activeTurnId: () => string | undefined
  /** 会话是否已释放（释放后不再重试）。 */
  readonly disposed: () => boolean
  readonly now: () => number
  readonly executorId: string
}

/**
 * 停止当前轮：重试到轮次真的可中断为止。
 *
 * 重试期间轮次若自己结束，目标状态已达成（终态由事件流权威给出），按成功返回；
 * 预算耗尽则结构化拒绝并写明原因，不静默吞。
 * @param deps - 协作者。
 * @param turnId - 开始中断时的活动轮次。
 */
export async function interruptTurn(deps: InterruptDeps, turnId: string): Promise<void> {
  const deadline = deps.now() + CODEX_TIMEOUTS.interruptRaceBudgetMs
  for (;;) {
    try {
      await deps.interrupt()
      return
    } catch (error) {
      if (!isTurnNotActive(error)) throw error
      // 轮次在重试期间自己结束：没有可停的对象了，终态已经在事件流里。
      if (deps.activeTurnId() !== turnId) return
      if (deps.disposed()) throw error
      if (deps.now() >= deadline) {
        throw serviceError(
          'not_deliverable',
          `${deps.executorId} 的轮次 ${turnId} 在 ${String(CODEX_TIMEOUTS.interruptRaceBudgetMs)}ms 内始终未进入可中断状态：`
            + 'app-server 一直回「no active turn to interrupt」（turn/start 已给出 turnId，服务端轮次却不认）',
          error,
        )
      }
      await sleep(CODEX_TIMEOUTS.interruptRaceRetryMs)
    }
  }
}
