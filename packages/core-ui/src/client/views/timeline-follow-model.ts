/**
 * BUG-20261017016：时间线的阅读辅助（纯函数，node 单测覆盖）。
 * - 长消息默认折叠：超过 {@link COLLAPSE_LINES} 行或 {@link COLLAPSE_CHARS} 字。
 * - 贴底跟随：用户停在底部附近（{@link NEAR_BOTTOM_PX} 内）时，新内容出现自动滚到底；往上翻了就不打扰。
 * - 视口外的待处理项（待审批 / 待回答）：给出数量，点一下跳过去。
 * @module @qiaozhi/orkest-core-ui/client/views/timeline-follow-model
 */

export const COLLAPSE_LINES = 8
export const COLLAPSE_CHARS = 480
export const NEAR_BOTTOM_PX = 80

/** 待处理项的选择器：待审批卡与待回答的提问卡。 */
export const PENDING_SELECTOR = '[data-approval-card][data-approval-status="pending"],[data-question-card][data-question-status="pending"]'

export function isLongMessage(body: string): boolean {
  return body.split('\n').length > COLLAPSE_LINES || body.length > COLLAPSE_CHARS
}

export function isNearBottom(m: { readonly scrollTop: number; readonly clientHeight: number; readonly scrollHeight: number }): boolean {
  return m.scrollHeight - m.scrollTop - m.clientHeight <= NEAR_BOTTOM_PX
}

/** 不在可视区内的项（完全在上方或下方）；部分可见的算可见。 */
export function offscreenOf(items: readonly { readonly top: number; readonly bottom: number }[], view: { readonly top: number; readonly bottom: number }): number[] {
  return items.flatMap((r, i) => (r.bottom <= view.top || r.top >= view.bottom ? [i] : []))
}

export function pendingJumpText(count: number): string {
  return `有 ${String(count)} 项待你处理 ↓`
}

export interface TimelineScrollState {
  readonly focus: string | undefined
  readonly lastFocused: string | undefined
  readonly hasFocusTarget: boolean
  readonly entryCount: number
  readonly prevEntryCount: number
}

export interface TimelineScrollDecision {
  readonly action: 'focus' | 'bottom' | 'none'
  readonly nextLastFocused: string | undefined
  readonly nextPrevEntryCount: number
}

/**
 * BUG-20261215001：聚焦定位只在 `focus` 首次生效（且目标已挂载）时执行一次；
 * 之后同一 `focus` 残留期间若有新条目到达（如采纳推荐产生新派工），应正常跟随底部而非拉回旧派工。
 */
export function timelineScrollAction(s: TimelineScrollState): TimelineScrollDecision {
  if (s.focus !== undefined && s.focus !== s.lastFocused) {
    if (s.hasFocusTarget) return { action: 'focus', nextLastFocused: s.focus, nextPrevEntryCount: s.entryCount }
    return { action: 'none', nextLastFocused: s.lastFocused, nextPrevEntryCount: s.entryCount }
  }
  const nextLastFocused = s.focus === undefined ? undefined : s.lastFocused
  if (s.entryCount > s.prevEntryCount) return { action: 'bottom', nextLastFocused, nextPrevEntryCount: s.entryCount }
  return { action: 'none', nextLastFocused, nextPrevEntryCount: s.entryCount }
}
