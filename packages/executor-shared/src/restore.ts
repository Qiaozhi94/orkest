/**
 * 接管恢复用的两个纯函数（从 takeover.ts 拆出，保持单文件 ≤ 350 行；takeover.ts 原样 re-export）。
 *
 * clearTurnClosers 走**精确版本的静态依赖**（`@deepseek-ai/dsh-session` 公开导出）：缺失时应该在
 * 类型检查 / 加载期就红，而不是运行时静默「假装修复过」。
 */
import { interruptedTurnClosers } from '@deepseek-ai/dsh-session'
import type { SessionEvent } from '@deepseek-ai/dsh-session'

import type { PersistedHandleLike, RestoredOptions } from './takeover.ts'

/**
 * 组装 `ctx.sessions.prepare` 的恢复入参。
 *
 * 三个约束来自上游实现，写错任何一个都会让恢复出的会话与磁盘日志不一致：`seed` 必须是
 * **独立拥有**的数组（故此处复制）、`meta` 必须是 header 的独立深拷贝（上游据此校验并原地
 * 冻结）、`inheritedEventCount` 与 `eventState` 必须原样透传（fork 前缀长度与别名状态）。
 * @param handle - 已打开的持久化句柄（提供 header 与 fork 继承前缀长度）。
 * @param cold - `handle.read(0)` 的冷读结果。
 * @param closers - 崩溃修复补写的闭合事件；没有则传空数组。
 * @returns `prepare` 的恢复入参。
 */
export function restoredSessionOptions(
  handle: Pick<PersistedHandleLike, 'header' | 'inheritedEventCount'>,
  cold: { readonly events: readonly unknown[]; readonly eventState: string },
  closers: readonly unknown[],
): RestoredOptions {
  return {
    seed: [...cold.events, ...closers],
    meta: structuredClone(handle.header),
    inheritedEventCount: handle.inheritedEventCount,
    eventState: cold.eventState,
  }
}

/**
 * 未闭合轮次的补闭合事件（静态转发上游 `interruptedTurnClosers`）。
 * @param events - 冷读到的完整事件数组。
 * @returns 需要 append 的合成闭合事件；日志已平衡时为空数组。
 */
export function turnClosers(events: readonly unknown[]): readonly unknown[] {
  return interruptedTurnClosers(events as readonly SessionEvent[])
}
