/**
 * F016 DR-001 —— `orkest-evidence` domain 的读写面：**先校验再写**（静默失效 #11 同理）。
 *
 * 上游 domain 的 `put` 不校验 schema：坏值照样落盘、本进程读得到，重启后被当作缺失——数据静默消失。所以一切写入只经
 * {@link EvidenceStore.put}：按表的 zod schema 解析通过才 `put`，不通过即抛错、介质不变。
 *
 * - 读是同步的（上游 domain 读内存）；`open()` 之前与 `close()` 之后读写一律结构化失败，不静默返回空。
 * - 持锁后才打开（同 Artifact / executor-shared）：profile 里有 `orkestInstanceLock` 时先取锁，被拒的实例不碰数据根。
 * - 卸载只关域句柄：本模块不提供删除接口（卸载后历史可读）。
 * - `beforeDomainClose`：域句柄与其存储单元无论被谁关都先等它（插件串行队列里的在途写入落完再关）。
 */
import { EVIDENCE_DOMAIN_SPEC, EVIDENCE_TABLES, EVIDENCE_UNIT, evidenceRecordSchemas, recordKeyOf } from './schema.ts'
import type { EvidenceRecordOf, EvidenceTable } from './schema.ts'

/** `ctx.storageDomain` 的最小面。 */
export interface DomainFacilityLike {
  open(spec: unknown): Promise<unknown>
}

/** core-storage 的实例锁（结构类型，不 value-import 别的插件）。 */
export interface InstanceLockLike {
  acquire(): Promise<{ readonly ok: true } | { readonly ok: false; readonly message: string }>
}

export interface EvidenceStoreOptions {
  /** 现取实例锁（装载顺序不定）；没有锁服务时直接打开。 */
  readonly lock?: () => InstanceLockLike | undefined
  readonly beforeDomainClose?: () => Promise<void>
}

export interface EvidenceStore {
  open(): Promise<void>
  close(): Promise<void>
  get<T extends EvidenceTable>(table: T, key: string): EvidenceRecordOf[T] | undefined
  list<T extends EvidenceTable>(table: T): readonly EvidenceRecordOf[T][]
  /** 先校验再写：不通过 schema 即抛错，介质不变。返回落盘用的键。 */
  put<T extends EvidenceTable>(table: T, record: EvidenceRecordOf[T]): Promise<string>
}

interface TableLike {
  get(key: string): unknown
  entries(): IterableIterator<[string, unknown]>
  put(key: string, value: unknown): Promise<void>
}

interface DomainHandleLike {
  table(name: string): unknown
  close(): Promise<void>
}

/** 一条记录的校验：不通过即抛，报错带出问题字段路径。 */
export function parseRecord<T extends EvidenceTable>(table: T, raw: unknown, key: string): EvidenceRecordOf[T] {
  const parsed = evidenceRecordSchemas[table].safeParse(raw)
  if (!parsed.success) {
    const issues = parsed.error.issues.map(i => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ')
    throw new Error(`${EVIDENCE_UNIT}: ${table} 记录 "${key}" 不符合 schema（${issues}）`)
  }
  return parsed.data as EvidenceRecordOf[T]
}

/** 把对象自己的 `close()` 换成「先等 `gate` 再关」；并发与重复调用合流为同一次。 */
function gateClose(target: { close(): Promise<void> }, gate: () => Promise<void>): void {
  const close = target.close.bind(target)
  let closing: Promise<void> | undefined
  target.close = () => (closing ??= (async () => {
    await gate().catch(() => undefined)
    await close()
  })())
}

export function createEvidenceStore(facility: DomainFacilityLike, options: EvidenceStoreOptions = {}): EvidenceStore {
  let domain: DomainHandleLike | undefined
  let tables: Record<EvidenceTable, TableLike> | undefined
  let opening: Promise<void> | undefined

  const require = (): Record<EvidenceTable, TableLike> => {
    if (tables === undefined) throw new Error(`${EVIDENCE_UNIT}: store is not open (call open() before reading or writing)`)
    return tables
  }

  const doOpen = async (): Promise<void> => {
    const lock = options.lock?.()
    if (lock !== undefined) {
      const acquired = await lock.acquire()
      if (!acquired.ok) throw new Error(`${EVIDENCE_UNIT}: 存储域未打开：${acquired.message}`)
    }
    const opened: unknown = await facility.open(EVIDENCE_DOMAIN_SPEC)
    if (opened === null || typeof opened !== 'object' || typeof (opened as DomainHandleLike).table !== 'function') {
      throw new Error(`${EVIDENCE_UNIT}: storageDomain.open() 没有返回 domain 句柄`)
    }
    const handle = opened as DomainHandleLike
    const gate = options.beforeDomainClose
    if (gate !== undefined) {
      // 依赖上游 `DomainImpl` 的 `unit` 字段（后端卸载直接关它）；字段不在时只闸句柄。
      gateClose(handle, gate)
      const unit = (handle as { unit?: unknown }).unit
      if (unit !== null && typeof unit === 'object' && typeof (unit as { close?: unknown }).close === 'function') gateClose(unit as { close(): Promise<void> }, gate)
    }
    tables = Object.fromEntries((Object.keys(EVIDENCE_TABLES) as EvidenceTable[]).map(t => [t, handle.table(EVIDENCE_TABLES[t]) as TableLike])) as Record<EvidenceTable, TableLike>
    domain = handle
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
      if (handle !== undefined) await handle.close()
    },

    get(table, key) {
      const raw = require()[table].get(key)
      return raw === undefined ? undefined : parseRecord(table, raw, key)
    },

    list(table) {
      const out: EvidenceRecordOf[typeof table][] = []
      for (const [key, raw] of require()[table].entries()) out.push(parseRecord(table, raw, key))
      return out
    },

    async put(table, record) {
      const key = recordKeyOf(table, record)
      const parsed = parseRecord(table, record, key)
      await require()[table].put(key, parsed)
      return key
    },
  }
}
