/**
 * F020 T010：未读 / 需处理派生（spec FR-005 / FR-006；design §3「派生口径」、§5「阅读」）。
 *
 * 两个状态正交、互不推导：
 * - **未读** = `delivery ∉ {baseline, disabled}` ∧ `read_at` 为空——只看投递去向与阅读时间；
 * - **需处理** = `closed_at` 为空——`closed_at` 由 Watcher 依 Core Attention 现状写入（同键同一时刻至多一条未结束），
 *   本模块不读 Attention、不存需处理。
 *
 * 全部是只读纯函数：派生（收件箱、未读数）从不产生写入；改变阅读状态只有 `markReadPatch` / `initialReadOf` 两条路，
 * 都只返回补丁、由记录库写入（页面重连、重新订阅、宿主重启只走派生，不会把未读改成已读）。
 */
import type { Delivery, NotificationRecord } from './types.ts'

/** 收件箱最多列出的条数（design §3）。 */
export const INBOX_LIMIT = 200

/** 不参与阅读的去向：基线与类型已关闭从不计未读、标已读对它们无效。 */
const NOT_READABLE: ReadonlySet<Delivery> = new Set<Delivery>(['baseline', 'disabled'])

type ReadFields = Pick<NotificationRecord, 'delivery' | 'read_at'>

/** 收件箱成员：类型已关闭的不进收件箱（基线在列）。 */
export function inInbox(r: Pick<NotificationRecord, 'delivery'>): boolean {
  return r.delivery !== 'disabled'
}

/** 未读：进入了投递判定（非基线、非类型已关闭）且尚未阅读。 */
export function isUnread(r: ReadFields): boolean {
  return !NOT_READABLE.has(r.delivery) && r.read_at === undefined
}

/** 需处理：该次出现尚未结束。 */
export function requiresAction(r: Pick<NotificationRecord, 'closed_at'>): boolean {
  return r.closed_at === undefined
}

export interface InboxEntry {
  readonly record: NotificationRecord
  readonly unread: boolean
  readonly requiresAction: boolean
}

/** 收件箱排序：`opened_at` 倒序；同刻按 `seq` 倒序、再按 `occurrence_id`，结果确定。 */
function newerFirst(a: NotificationRecord, b: NotificationRecord): number {
  if (a.opened_at !== b.opened_at) return a.opened_at < b.opened_at ? 1 : -1
  if (a.seq !== b.seq) return b.seq - a.seq
  return a.occurrence_id < b.occurrence_id ? 1 : a.occurrence_id > b.occurrence_id ? -1 : 0
}

/** 收件箱：成员按 `opened_at` 倒序取最近 `limit` 条，每条带未读 / 需处理。不改入参。 */
export function inboxOf(records: readonly NotificationRecord[], limit: number = INBOX_LIMIT): readonly InboxEntry[] {
  return records
    .filter(inInbox)
    .sort(newerFirst)
    .slice(0, Math.max(0, limit))
    .map(record => ({ record, unread: isUnread(record), requiresAction: requiresAction(record) }))
}

/** 未读数：只数未读口径（覆盖全部记录，不受收件箱条数上限截断）。 */
export function unreadCount(records: readonly ReadFields[]): number {
  let n = 0
  for (const r of records) if (isUnread(r)) n += 1
  return n
}

export type ReadVia = NonNullable<NotificationRecord['read_via']>
export interface ReadPatch {
  readonly read_at: string
  readonly read_via: ReadVia
}

/**
 * 标已读允许作用的记录与写入内容：只有未读的记录得到补丁；已读的幂等（返回 `undefined`，不改原阅读时间与方式）；
 * 基线 / 类型已关闭的忽略（返回 `undefined`）。补丁只含 `read_at` / `read_via`，不碰需处理。
 * 未知 id 的报错（`notification_not_found`）归调用方（Remote），本函数只看已找到的记录。
 */
export function markReadPatch(r: ReadFields, via: ReadVia, nowIso: string): ReadPatch | undefined {
  return isUnread(r) ? { read_at: nowIso, read_via: via } : undefined
}

/** 「全部标为已读」作用的记录 id：只挑未读口径内的，按入参顺序。 */
export function markAllReadIds(records: readonly (ReadFields & Pick<NotificationRecord, 'id'>)[]): readonly string[] {
  return records.filter(isUnread).map(r => r.id)
}

/** 写入记录时的阅读字段：投递时正在查看该 Room（FR-002 第 2 条）→ 写入即已读；其它去向不带阅读。 */
export function initialReadOf(delivery: Delivery, nowIso: string): Partial<ReadPatch> {
  return delivery === 'viewing' ? { read_at: nowIso, read_via: 'viewing' } : {}
}
