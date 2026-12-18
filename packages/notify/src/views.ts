/**
 * F020 T009：Remote 载荷的纯函数构造（design §4 `deliveries` / `inbox`）。
 *
 * - 投递：桌面的标题 / 正文 / tag 一律取 `desktopNotice`（FR-007：正文从不含 summary），合并计数 = 组内其它条数；
 *   页内的标题取任务标题 → 会话标题 → 通知类型显示名，正文是 summary（只在 Orkest 页面内显示）。
 * - 收件箱：成员与未读 / 需处理只经 `read-state.ts` 派生（只读，不写 `read_at`）。
 */
import { desktopNotice } from './desktop-copy.ts'
import { KIND_LABELS } from './kind-map.ts'
import { inboxOf, unreadCount } from './read-state.ts'
import type { ChannelState, DeliveryPush, InboxItem, InboxView, NotificationRecord, NotifySettings, NotifyTarget, PageState } from './types.ts'

export function targetOf(r: Pick<NotificationRecord, 'room_id' | 'task_id' | 'ref'>): NotifyTarget {
  return { roomId: r.room_id, ...(r.task_id === undefined ? {} : { taskId: r.task_id }), ref: { kind: r.ref.kind, id: r.ref.id } }
}

/** 页内提示的标题：任务标题 → 会话标题 → 通知类型显示名（取第一个非空行）。 */
function inAppTitleOf(r: NotificationRecord): string {
  for (const raw of [r.task_title, r.room_title]) {
    const line = raw?.split(/\r?\n/u).map(l => l.trim()).find(l => l.length > 0)
    if (line !== undefined) return line
  }
  return KIND_LABELS[r.kind]
}

/** 一次投递的载荷；只对去向为页内 / 桌面的记录调用。 */
export function deliveryPushOf(r: NotificationRecord, mergedIds: readonly string[], settings: NotifySettings): DeliveryPush {
  const base = { id: r.id, summary: r.summary, kind: r.kind, code: r.code, target: targetOf(r), mergedIds: [...mergedIds] }
  if (r.delivery === 'desktop') {
    const notice = desktopNotice(r, { detail: settings.desktopDetail, others: Math.max(0, mergedIds.length - 1) })
    return { ...base, channel: 'desktop', title: notice.title, body: notice.body, tag: notice.tag }
  }
  return { ...base, channel: 'in_app', title: inAppTitleOf(r), body: r.summary }
}

export function channelsOf(settings: NotifySettings, page: PageState | undefined): ChannelState {
  return { inApp: settings.inApp, desktop: settings.desktop, ...(page === undefined ? {} : { desktopState: page.desktop }) }
}

export function inboxViewOf(records: readonly NotificationRecord[], channels: ChannelState, coreReady: boolean): InboxView {
  const items: InboxItem[] = inboxOf(records).map(({ record: r, unread, requiresAction }) => ({
    id: r.id, code: r.code, kind: r.kind, summary: r.summary,
    ...(r.task_title === undefined ? {} : { taskTitle: r.task_title }), ...(r.room_title === undefined ? {} : { roomTitle: r.room_title }),
    openedAt: r.opened_at, ...(r.closed_at === undefined ? {} : { closedAt: r.closed_at }),
    unread, requiresAction, delivery: r.delivery, deliveryReason: r.delivery_reason,
    ...(r.ack_result === undefined ? {} : { ackResult: r.ack_result }), ...(r.ack_reason === undefined ? {} : { ackReason: r.ack_reason }),
    target: targetOf(r),
    ...(r.requests === undefined || r.requests.length === 0 ? {} : { requests: r.requests }),
  }))
  return { ok: true, items, unreadCount: unreadCount(records), channels, core: coreReady ? 'ready' : 'not_ready' }
}
