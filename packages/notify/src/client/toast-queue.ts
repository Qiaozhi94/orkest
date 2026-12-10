/**
 * F020 T014（`FR-004`, `UX-001`, `AC-012`；design §6「页内提示」；插件交互稿 NT-07）—— 页内提示栈的纯模型（不可变状态 + 纯函数）。
 *
 * - 最多 {@link TOAST_LIMIT} 条在场，最旧在上；新来的超出上限时最旧的转入淡出（{@link TOAST_LEAVE_MS}）后移除——被挤掉的
 *   从状态里删掉，之后关掉别的也不会回来。
 * - 每条 {@link TOAST_HOLD_MS} 后淡出；悬停那条暂停；`paused`（页面闲置 3 分钟以上或页面不可见）时都不计时，恢复后才计时。
 *   已在淡出的条目不受暂停影响，走完淡出。
 * - 提醒已处理（收件箱流里该条 `requiresAction` 为 false）→ `handled`：改「已处理」样式、不立刻消失、照常计时；不回退。
 * - 关闭（×）与点击都只把这条移出栈；已读与否由调用方经 `markRead` 决定（关闭不改未读）。
 * @module @qiaozhi/orkest-notify/client/toast-queue
 */
import type { DeliveryPush, InboxItem } from '../types.ts'

export const TOAST_LIMIT = 3
export const TOAST_HOLD_MS = 8000
export const TOAST_LEAVE_MS = 200
/** 活跃 = 3 分钟内有操作（spec FR-002）；超过即闲置，提示不计时。 */
export const IDLE_AFTER_MS = 180_000

export interface ToastItem {
  readonly id: string
  readonly push: DeliveryPush
  readonly handled: boolean
  readonly hovered: boolean
  /** 剩余显示时长（毫秒）。 */
  readonly remainingMs: number
  /** 淡出中（到 0 即移除）。 */
  readonly leaving: boolean
  readonly leaveMs: number
}

export interface ToastState {
  readonly items: readonly ToastItem[]
}

const EMPTY: ToastState = Object.freeze({ items: Object.freeze([]) as readonly ToastItem[] })

export function emptyToasts(): ToastState {
  return EMPTY
}

export function isIdle(now: number, lastActivityAt: number): boolean {
  return now - lastActivityAt > IDLE_AFTER_MS
}

const leave = (t: ToastItem): ToastItem => (t.leaving ? t : { ...t, leaving: true, leaveMs: TOAST_LEAVE_MS })

/** 推入一条页内投递；同一 id 已在栈里（流重连重发）不重复。 */
export function addToast(state: ToastState, push: DeliveryPush): ToastState {
  if (state.items.some(t => t.id === push.id)) return state
  let items: ToastItem[] = [...state.items, { id: push.id, push, handled: false, hovered: false, remainingMs: TOAST_HOLD_MS, leaving: false, leaveMs: 0 }]
  let excess = items.filter(t => !t.leaving).length - TOAST_LIMIT
  if (excess > 0) {
    items = items.map(t => {
      if (excess <= 0 || t.leaving) return t
      excess -= 1
      return leave(t)
    })
  }
  return { items }
}

/** 关闭 / 点击后移出栈（先淡出）。 */
export function dismissToast(state: ToastState, id: string): ToastState {
  const hit = state.items.find(t => t.id === id)
  if (hit === undefined || hit.leaving) return state
  return { items: state.items.map(t => (t.id === id ? leave(t) : t)) }
}

export function hoverToast(state: ToastState, id: string, hovered: boolean): ToastState {
  if (!state.items.some(t => t.id === id && t.hovered !== hovered)) return state
  return { items: state.items.map(t => (t.id === id ? { ...t, hovered } : t)) }
}

/** 按收件箱流更新「已处理」：只把列出且不再需处理的条目标为已处理；没列出的不动，已处理不回退。 */
export function applyInbox(state: ToastState, items: readonly InboxItem[]): ToastState {
  if (state.items.length === 0) return state
  const done = new Set(items.filter(i => !i.requiresAction).map(i => i.id))
  if (!state.items.some(t => !t.handled && done.has(t.id))) return state
  return { items: state.items.map(t => (!t.handled && done.has(t.id) ? { ...t, handled: true } : t)) }
}

/** 时间前进 `elapsedMs`；`paused` = 页面闲置或不可见。 */
export function tickToasts(state: ToastState, elapsedMs: number, opts: { readonly paused: boolean }): ToastState {
  if (state.items.length === 0 || elapsedMs <= 0) return state
  const next: ToastItem[] = []
  for (const t of state.items) {
    if (t.leaving) {
      const leaveMs = t.leaveMs - elapsedMs
      if (leaveMs > 0) next.push({ ...t, leaveMs })
      continue
    }
    if (opts.paused || t.hovered) { next.push(t); continue }
    const remainingMs = t.remainingMs - elapsedMs
    next.push(remainingMs > 0 ? { ...t, remainingMs } : leave({ ...t, remainingMs: 0 }))
  }
  return { items: next }
}

/** 渲染用：栈里全部条目（含淡出中的），最旧在前。 */
export function visibleToasts(state: ToastState): readonly ToastItem[] {
  return state.items
}

/** 计时状态（界面 `data-ntf-toast-timer`，与交互稿同名）。 */
export function timerStateOf(t: ToastItem, paused: boolean): 'running' | 'hover' | 'idle' {
  if (t.hovered) return 'hover'
  return paused ? 'idle' : 'running'
}

/** 是否还有要推进的计时（没有就停掉驱动计时器）。 */
export function hasLiveTimers(state: ToastState): boolean {
  return state.items.length > 0
}
