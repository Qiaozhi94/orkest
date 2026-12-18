/**
 * F020 DR-001 / DR-002 —— 通知插件自有 domain `orkest-notify`（design §3）。
 *
 * - `notifications`：一行 = Core 强提醒的一次出现。出现身份 `<source_key>#<seq>`（`occurrence_id`），记录键是由它确定性
 *   派生的 `id`（json 后端的键只认 `[A-Za-z0-9_-]+`，出现身份里有 `:` 与 `#`）；去向随记录一次写入，之后只改可变字段。
 * - `meta`：单行，首次启用时刻与运行心跳（启动时判基线，design §5）。
 *
 * 静默失效 #2：本 domain 已进 `check:storage-optional` 快照，**此后新增字段一律 optional**。写入只经 `store.ts` 的先校验再写入口
 * （与 #11 同理：上游 `put` 不校验 schema）。
 */
import { createHash } from 'node:crypto'

import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { ATTENTION_CODES } from '@qiaozhi/orkest-core-domain'
import { z } from 'zod'

import { NOTIFY_KINDS } from './types.ts'
import type { NotificationRecord } from './types.ts'

/** 逻辑名（design / 报错里引用的名字）。 */
export const NOTIFY_DOMAIN = 'orkest-notify'

/** 落盘单元名：dsh 的 `UNIT_NAME_RE` 不允许连字符；改名 = 历史通知变成读不到也不报错的孤儿（测试锁死）。 */
export const NOTIFY_UNIT = NOTIFY_DOMAIN.replaceAll('-', '_')

/** 表名同属持久化布局（测试锁死）。 */
export const NOTIFY_TABLES = { notifications: 'notifications', meta: 'meta' } as const
export type NotifyTable = keyof typeof NOTIFY_TABLES

/** `meta` 表唯一一行的键。 */
export const META_KEY = 'state'

export const DELIVERIES = ['viewing', 'in_app', 'desktop', 'unreachable', 'baseline', 'disabled'] as const
export const ACK_RESULTS = ['shown', 'failed', 'unconfirmed'] as const
export const READ_VIAS = ['open', 'viewing', 'mark'] as const

const iso = z.string().min(1)
const NOTIFICATION_ID = /^ntf_[0-9a-f]{24}$/u

export const notifyRecordSchemas = {
  notifications: z.object({
    occurrence_id: z.string().min(1),
    id: z.string().regex(NOTIFICATION_ID),
    source_key: z.string().min(1),
    seq: z.number().int().min(1),
    code: z.enum(ATTENTION_CODES),
    kind: z.enum(NOTIFY_KINDS),
    room_id: z.string().min(1),
    task_id: z.string().min(1).optional(),
    ref: z.object({ kind: z.enum(['dispatch', 'coordinator_call']), id: z.string().min(1) }),
    summary: z.string(),
    task_title: z.string().optional(),
    room_title: z.string().optional(),
    opened_at: iso,
    closed_at: iso.optional(),
    created_at: iso,
    delivery: z.enum(DELIVERIES),
    delivery_reason: z.string(),
    delivered_to: z.string().min(1).optional(),
    merged_into: z.string().regex(NOTIFICATION_ID).optional(),
    ack_at: iso.optional(),
    ack_result: z.enum(ACK_RESULTS).optional(),
    ack_reason: z.string().optional(),
    read_at: iso.optional(),
    read_via: z.enum(READ_VIAS).optional(),
    requests: z.array(z.object({ kind: z.enum(['approval', 'input']), executionId: z.string().min(1), requestId: z.string().min(1) })).optional(),
  }),
  meta: z.object({
    first_enabled_at: iso,
    last_heartbeat_at: iso,
  }),
}

export type NotifyMeta = z.infer<typeof notifyRecordSchemas.meta>

export interface NotifyRecordOf {
  readonly notifications: NotificationRecord
  readonly meta: NotifyMeta
}

/**
 * 域声明：模块加载即校验名字与版本。`per-record`：一次出现一个文件，写放大不随历史增长。`invalidRecords` 保持默认的
 * 「拒绝」：读不懂的通知记录若被静默挪走，该次出现就会被当成「没通知过」而重投（宁可插件起不来、availability 报出来）。
 */
export const NOTIFY_DOMAIN_SPEC = defineDomain({
  name: NOTIFY_UNIT,
  version: 1,
  /** 首个 schema：没有可兼容的旧版本。 */
  compatibleVersions: [],
  layout: 'per-record',
  tables: {
    notifications: domainTable<string, NotificationRecord>(notifyRecordSchemas.notifications),
    meta: domainTable<string, NotifyMeta>(notifyRecordSchemas.meta),
  },
})

const sha256Hex = (text: string): string => createHash('sha256').update(text).digest('hex')

/** 出现身份：`<source_key>#<seq>`（seq 从 1 起）。 */
export function occurrenceIdOf(sourceKey: string, seq: number): string {
  return `${sourceKey}#${String(seq)}`
}

/** 通知 id = 记录键：`ntf_` + sha256(出现身份) 前 24 位 hex（确定性，同一次出现只有一个 id）。 */
export function notificationIdOf(occurrenceId: string): string {
  return `ntf_${sha256Hex(occurrenceId).slice(0, 24)}`
}

/** 保留规则的参数（design §3「保留」）。 */
export interface RetentionOptions {
  /** 已结束记录的保留天数，缺省 30。 */
  readonly maxAgeDays?: number
  /** 总数上限，缺省 2000。 */
  readonly cap?: number
}

export const RETENTION_DEFAULTS = { maxAgeDays: 30, cap: 2000 } as const

/**
 * 该删的记录 id：已结束（`closed_at` 非空）且出现早于 `maxAgeDays` 天的一律删（不论已读未读）；之后仍超 `cap` 时，
 * 从最旧的已结束记录删起；未结束的记录（需处理）从不删——全是未结束时宁可超上限。
 */
export function retentionVictims(records: readonly NotificationRecord[], now: number, options: RetentionOptions = {}): readonly string[] {
  const maxAgeMs = (options.maxAgeDays ?? RETENTION_DEFAULTS.maxAgeDays) * 86_400_000
  const cap = options.cap ?? RETENTION_DEFAULTS.cap
  const victims = new Set<string>()
  for (const r of records) {
    if (r.closed_at !== undefined && now - Date.parse(r.opened_at) > maxAgeMs) victims.add(r.id)
  }
  let remaining = records.length - victims.size
  if (remaining > cap) {
    const closed = records.filter(r => r.closed_at !== undefined && !victims.has(r.id)).sort((a, b) => Date.parse(a.opened_at) - Date.parse(b.opened_at))
    for (const r of closed) {
      if (remaining <= cap) break
      victims.add(r.id)
      remaining -= 1
    }
  }
  return [...victims]
}
