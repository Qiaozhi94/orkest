/**
 * 该成员上一次已交付派工的查询（F003 T009 起用于选会话；F004 T010 删除过渡规则时从 context-rule.ts 挪来，语义不变）。
 */
import type { Dispatch, ExecutionRef } from './model.ts'

/**
 * 该成员上一次**已交付**（有 ExecutionRef）的 Dispatch。被撤销、`start_interrupted` 或 F002 同步拒绝的
 * 派工从未交给执行器，不算——否则它们的来源消息会被续派增量跳过（F003 spec FR-006）。
 */
export function previousDeliveredDispatchOf<D extends Pick<Dispatch, 'dispatch_id' | 'target_participant_id' | 'created_at' | 'source_message_id'>>(
  participantId: string,
  dispatches: readonly D[],
  executions: readonly Pick<ExecutionRef, 'dispatch_id'>[],
): D | undefined {
  const delivered = new Set(executions.map(e => e.dispatch_id))
  let latest: D | undefined
  for (const d of dispatches) {
    if (d.target_participant_id !== participantId || !delivered.has(d.dispatch_id)) continue
    if (latest === undefined || d.created_at > latest.created_at) latest = d
  }
  return latest
}

/**
 * F037：交付结果不明（交付窗口内崩溃、重启时读不出会话日志）。它可能已交给执行器——界面不得称其「未交付」，
 * 编号成员不因它离开，其来源消息再给同一成员时带提醒（F037 design §2，四个使用方共用这一个条件）。
 * 它仍不算「上一次已交付」：没有 ExecutionRef，就没有可续的执行与会话。
 */
export function isDeliveryUnknown(d: Pick<Dispatch, 'state' | 'failure_code'>): boolean {
  return d.state === 'failed' && d.failure_code === 'delivery_unknown'
}
