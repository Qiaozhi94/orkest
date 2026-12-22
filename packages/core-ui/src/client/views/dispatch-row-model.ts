/**
 * 派工行纯判定逻辑（BUG-20261215001 / BUG-20261215005）：
 * - 采纳推荐后的启动倒计时以 `confirmed_at` 为基准，普通派工回退 `created_at`；
 * - 已有执行记录时不再在成员消息上方重复渲染「✓ 已指派」行。
 * @module @qiaozhi/orkest-core-ui/client/views/dispatch-row-model
 */

export function pendingStartRemainingSec(
  dispatch: { readonly created_at: string; readonly confirmed_at?: string },
  nowMs: number,
  windowMs: number,
): number {
  const anchor = Date.parse(dispatch.confirmed_at ?? dispatch.created_at)
  return Math.max(0, Math.ceil((anchor + windowMs - nowMs) / 1000))
}

export function shouldShowAssignedLine(
  dispatch: { readonly submitted_at?: string },
  hasExecution: boolean,
): boolean {
  return dispatch.submitted_at !== undefined && !hasExecution
}
