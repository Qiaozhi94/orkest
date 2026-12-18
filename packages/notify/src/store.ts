/**
 * F020 DR-001 / DR-002 —— `orkest-notify` domain 的读写面：**先校验再写**（静默失效 #11 同理）。
 *
 * 上游 domain 的 `put` 不校验 schema：坏值照样落盘、本进程读得到，重启后被当作缺失。所以一切写入只经本模块：按表的 zod
 * schema 解析通过才 `put`，不通过即抛错、介质不变。
 *
 * - `putFirst`：同一次出现只写一次（记录键已存在即返回 false，不覆盖）——去向随这一次写入定下（design §5「先写后投」）。
 * - `update`：只改可变字段（结束、送达确认、阅读）；投递去向、出现身份与来源从这个接口上改不了。
 * - 读是同步的（上游 domain 读内存）；`open()` 之前与 `close()` 之后读写一律结构化失败，不静默返回空。
 * - 持锁后才打开（与 artifact / executor-shared 同口径）：profile 里有实例锁时先取锁，被拒的实例不碰数据根。
 */
import { META_KEY, NOTIFY_DOMAIN_SPEC, NOTIFY_TABLES, NOTIFY_UNIT, notifyRecordSchemas } from './schema.ts'
import type { NotifyMeta, NotifyRecordOf, NotifyTable } from './schema.ts'
import type { NotificationRecord } from './types.ts'

/** `ctx.storageDomain` 的最小面。 */
export interface DomainFacilityLike {
  open(spec: unknown): Promise<unknown>
}

/** core-storage 的实例锁（结构类型，不 value-import 别的插件）。 */
export interface InstanceLockLike {
  acquire(): Promise<{ readonly ok: true } | { readonly ok: false; readonly message: string }>
}

export interface NotifyStoreOptions {
  /** 现取实例锁（装载顺序不定）；没有锁服务时直接打开。 */
  readonly lock?: () => InstanceLockLike | undefined
}

/** 一条通知里可以在写入之后改的字段。 */
export type MutableFields = Pick<NotificationRecord, 'closed_at' | 'ack_at' | 'ack_result' | 'ack_reason' | 'read_at' | 'read_via' | 'requests'>
const MUTABLE_KEYS: readonly (keyof MutableFields)[] = ['closed_at', 'ack_at', 'ack_result', 'ack_reason', 'read_at', 'read_via', 'requests']

export interface NotifyStore {
  open(): Promise<void>
  close(): Promise<void>
  notification(id: string): NotificationRecord | undefined
  notifications(): readonly NotificationRecord[]
  /** 同一次出现只写一次：已存在返回 false、不覆盖；不通过 schema 即抛错。 */
  putFirst(record: NotificationRecord): Promise<boolean>
  /** 只改可变字段；未知 id 返回 undefined。 */
  update(id: string, patch: Partial<MutableFields>): Promise<NotificationRecord | undefined>
  /** 按 id 删除（保留清理用）；返回实际删掉的条数。 */
  remove(ids: readonly string[]): Promise<number>
  meta(): NotifyMeta | undefined
  putMeta(meta: NotifyMeta): Promise<void>
}

interface TableLike {
  get(key: string): unknown
  entries(): IterableIterator<[string, unknown]>
  put(key: string, value: unknown): Promise<void>
  delete(key: string): Promise<boolean>
}

interface DomainHandleLike {
  table(name: string): unknown
  close(): Promise<void>
}

/** 一条记录的校验：不通过即抛，报错带出问题字段路径。 */
export function parseRecord<T extends NotifyTable>(table: T, raw: unknown, key: string): NotifyRecordOf[T] {
  const parsed = notifyRecordSchemas[table].safeParse(raw)
  if (!parsed.success) {
    const issues = parsed.error.issues.map(i => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ')
    throw new Error(`${NOTIFY_UNIT}: ${table} 记录 "${key}" 不符合 schema（${issues}）`)
  }
  return parsed.data as NotifyRecordOf[T]
}

export function createNotifyStore(facility: DomainFacilityLike, options: NotifyStoreOptions = {}): NotifyStore {
  let domain: DomainHandleLike | undefined
  let tables: Record<NotifyTable, TableLike> | undefined
  let opening: Promise<void> | undefined
  /**
   * `notifications()` 的解析结果（CODE-006：收件箱流与 Watcher 每拍都读全表，逐条 zod 解析）。本模块是这张表唯一的写入方，
   * 每次写入落定（上游 `put` 先写盘、后改内存）之后清掉；打开 / 关闭也清掉。
   */
  let cache: readonly NotificationRecord[] | undefined
  const invalidate = (): void => { cache = undefined }
  const writing = async <T>(write: () => Promise<T>): Promise<T> => {
    try { return await write() } finally { invalidate() }
  }

  const require = (): Record<NotifyTable, TableLike> => {
    if (tables === undefined) throw new Error(`${NOTIFY_UNIT}: store is not open (call open() before reading or writing)`)
    return tables
  }
  const read = (id: string): NotificationRecord | undefined => {
    const raw = require().notifications.get(id)
    return raw === undefined ? undefined : parseRecord('notifications', raw, id)
  }

  const doOpen = async (): Promise<void> => {
    const lock = options.lock?.()
    if (lock !== undefined) {
      const acquired = await lock.acquire()
      if (!acquired.ok) throw new Error(`${NOTIFY_UNIT}: 存储域未打开：${acquired.message}`)
    }
    const opened: unknown = await facility.open(NOTIFY_DOMAIN_SPEC)
    if (opened === null || typeof opened !== 'object' || typeof (opened as DomainHandleLike).table !== 'function') {
      throw new Error(`${NOTIFY_UNIT}: storageDomain.open() 没有返回 domain 句柄`)
    }
    const handle = opened as DomainHandleLike
    tables = {
      notifications: handle.table(NOTIFY_TABLES.notifications) as TableLike,
      meta: handle.table(NOTIFY_TABLES.meta) as TableLike,
    }
    domain = handle
    invalidate()
  }

  return {
    open(): Promise<void> {
      if (domain !== undefined) return Promise.resolve()
      opening ??= doOpen().finally(() => { opening = undefined })
      return opening
    },

    async close(): Promise<void> {
      const handle = domain
      // 先摘引用：close 期间到达的读写必须失败，而不是写进正在拆的域。只关句柄，不删数据。
      domain = undefined
      tables = undefined
      invalidate()
      if (handle !== undefined) await handle.close()
    },

    notification: read,

    notifications() {
      const table = require().notifications
      if (cache !== undefined) return cache
      const out: NotificationRecord[] = []
      for (const [key, raw] of table.entries()) out.push(parseRecord('notifications', raw, key))
      cache = Object.freeze(out)
      return cache
    },

    async putFirst(record) {
      const table = require().notifications
      const parsed = parseRecord('notifications', record, record.id)
      if (table.get(parsed.id) !== undefined) return false
      await writing(() => table.put(parsed.id, parsed))
      return true
    },

    async update(id, patch) {
      const current = read(id)
      if (current === undefined) return undefined
      const next: Record<string, unknown> = { ...current }
      // 运行时也只取可变字段：调用方夹带的 delivery 等一律忽略（类型之外的第二道闸）。
      for (const key of MUTABLE_KEYS) if (key in patch) next[key] = patch[key]
      const parsed = parseRecord('notifications', next, id)
      const table = require().notifications
      await writing(() => table.put(id, parsed))
      return parsed
    },

    async remove(ids) {
      const table = require().notifications
      let removed = 0
      for (const id of ids) if (await writing(() => table.delete(id))) removed += 1
      return removed
    },

    meta() {
      const raw = require().meta.get(META_KEY)
      return raw === undefined ? undefined : parseRecord('meta', raw, META_KEY)
    },

    async putMeta(meta) {
      await require().meta.put(META_KEY, parseRecord('meta', meta, META_KEY))
    },
  }
}
