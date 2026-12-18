/**
 * F020 T016（`FR-006`, `FR-008`, `UX-002`, `UX-003`, `AC-006`, `AC-008`；design §6；插件交互稿 NT-01～NT-05）——
 * 竖栏通知入口与收件箱弹层的纯模型：界面组件只按这里的结果排版。
 *
 * - 入口：未读数徽标（无未读不显示数字、超过 99 写 99+；加载中 / 失败不显示）与无障碍标签。
 * - 收件箱：三态（加载中骨架 / 暂无通知 / 读取失败 + 原因，服务端 `unavailable` 同为失败态）；每条的未读点与需处理文字标签
 *   互不推导（UX-003：需处理是文字，不只靠颜色）、种类（按提醒码写）、标题（任务 · 会话，缺省回到类型名）、相对时间、
 *   悬停 / 聚焦显示的去向与理由（含送达确认）；Core 未就绪时记录照常列出、另写一行说明。
 * - 渠道状态行：设置开关以服务端 `channels` 为准，桌面能力优先取本页实时读数（刚点完「允许」就反映）。
 * @module @qiaozhi/orkest-notify/client/inbox-model
 */
import type { ChannelState, DesktopState, InboxItem, InboxView, NotifyKind, NotifyRequestRef, NotifyTarget } from '../types.ts'
import { COPY, DELIVERY_LABEL, KIND_LABEL, codeLabelOf } from './copy.ts'

/** 收件箱流在浏览器侧的状态：订阅中 / 收到一项 / 流失败（重试耗尽或手动重试前）。 */
export type InboxStream =
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly view: InboxView }
  | { readonly status: 'error'; readonly message: string }

export interface BellView {
  readonly unread: number
  readonly badge?: string
  readonly label: string
}

export type ChannelLineState = DesktopState | 'off'

export interface ChannelLine {
  readonly state: ChannelLineState
  readonly text: string
  /** 只有「尚未授权」时给「允许桌面通知」按钮（授权只能由这次点击发起）。 */
  readonly canAllow: boolean
  /** 页内提示与桌面都用不上时补一句。 */
  readonly inAppOff?: string
}

export interface InboxRow {
  readonly id: string
  readonly kind: NotifyKind
  readonly code: string
  readonly codeLabel: string
  readonly title: string
  readonly summary: string
  readonly day: string
  readonly time: string
  readonly unread: boolean
  readonly needs: boolean
  readonly needsText?: string
  readonly why: string
  readonly delivery: InboxItem['delivery']
  readonly target: NotifyTarget
  readonly requests?: readonly NotifyRequestRef[]
}

export interface InboxPanel {
  readonly state: 'loading' | 'empty' | 'ready' | 'error'
  readonly rows: readonly InboxRow[]
  readonly unreadCount: number
  readonly unreadText: string
  readonly canMarkAll: boolean
  readonly channel: ChannelLine
  readonly emptyText?: string
  readonly errorText?: string
  readonly coreNotice?: string
}

const pad = (n: number): string => String(n).padStart(2, '0')

/** 相对时间（同基线稿 `relTime`）；`at` / `now` 为毫秒。 */
export function relTime(at: number, now: number): string {
  const s = Math.max(0, Math.round((now - at) / 1000))
  if (s < 60) return '刚刚'
  if (s < 3600) return `${String(Math.floor(s / 60))} 分钟前`
  if (s < 86400) return `${String(Math.floor(s / 3600))} 小时前`
  const d = new Date(at)
  if (s < 172800) return `昨天 ${pad(d.getHours())}:${pad(d.getMinutes())}`
  return `${String(d.getMonth() + 1)} 月 ${String(d.getDate())} 日`
}

const unreadOf = (stream: InboxStream): number => (stream.status === 'ready' && stream.view.ok ? stream.view.unreadCount : 0)

export function bellOf(stream: InboxStream): BellView {
  const unread = unreadOf(stream)
  return { unread, ...(unread > 0 ? { badge: COPY.badge(unread) } : {}), label: COPY.bellLabel(unread) }
}

/** 悬停 / 聚焦时显示的投递去向与理由（含送达确认）。 */
export function whyOf(item: InboxItem): string {
  const parts = [DELIVERY_LABEL[item.delivery] ?? item.delivery, item.deliveryReason]
  if (item.ackResult === 'unconfirmed') parts.push(item.ackReason ?? COPY.ack.unconfirmed)
  if (item.ackResult === 'failed') parts.push(COPY.ack.failed(item.ackReason ?? ''))
  return parts.filter(p => p.length > 0).join(' · ')
}

function titleOf(item: InboxItem): string {
  const names = [item.taskTitle, item.roomTitle].filter((s): s is string => s !== undefined && s.trim().length > 0)
  const t = [...new Set(names)].join(' · ')
  return t.length > 0 ? t : KIND_LABEL[item.kind] ?? COPY.title
}

export function dayLabel(at: number, now: number): string {
  if (!Number.isFinite(at)) return '时间未知'
  const today = new Date(now)
  const then = new Date(at)
  if (then.toDateString() === today.toDateString()) return '今天'
  today.setDate(today.getDate() - 1)
  if (then.toDateString() === today.toDateString()) return '昨天'
  return then.toLocaleDateString('zh-CN')
}

export function rowOf(item: InboxItem, now: number): InboxRow {
  const at = Date.parse(item.openedAt)
  return {
    id: item.id, kind: item.kind, code: item.code, codeLabel: codeLabelOf(item.code), title: titleOf(item), summary: item.summary,
    day: dayLabel(at, now), time: Number.isFinite(at) ? relTime(at, now) : '', unread: item.unread, needs: item.requiresAction,
    ...(item.requiresAction ? { needsText: COPY.needs } : {}), why: whyOf(item), delivery: item.delivery, target: item.target,
    ...(item.requests === undefined || item.requests.length === 0 ? {} : { requests: item.requests }),
  }
}

export function channelLineOf(channels: ChannelState | undefined, localDesktop?: DesktopState): ChannelLine {
  const desktopOff = channels?.desktop === false
  const state: ChannelLineState = desktopOff ? 'off' : localDesktop ?? channels?.desktopState ?? 'default'
  const inAppOff = channels?.inApp === false && state !== 'granted' ? { inAppOff: COPY.channel.inAppOff } : {}
  return { state, text: COPY.channel[state], canAllow: state === 'default', ...inAppOff }
}

export function inboxPanelOf(stream: InboxStream, opts: { readonly now: number; readonly localDesktop?: DesktopState }): InboxPanel {
  const none = { rows: [], unreadCount: 0, unreadText: COPY.unread(0), canMarkAll: false }
  if (stream.status === 'loading') return { ...none, state: 'loading', channel: channelLineOf(undefined, opts.localDesktop) }
  if (stream.status === 'error') return { ...none, state: 'error', errorText: COPY.error(stream.message), channel: channelLineOf(undefined, opts.localDesktop) }
  const view = stream.view
  if (!view.ok) return { ...none, state: 'error', errorText: COPY.error(view.message), channel: channelLineOf(view.channels, opts.localDesktop) }
  const rows = view.items.map(i => rowOf(i, opts.now))
  return {
    state: rows.length === 0 ? 'empty' : 'ready',
    rows,
    unreadCount: view.unreadCount,
    unreadText: COPY.unread(view.unreadCount),
    canMarkAll: rows.length > 0 && view.unreadCount > 0,
    channel: channelLineOf(view.channels, opts.localDesktop),
    ...(rows.length === 0 ? { emptyText: COPY.empty } : {}),
    ...(view.core === 'not_ready' ? { coreNotice: COPY.coreNotReady } : {}),
  }
}
