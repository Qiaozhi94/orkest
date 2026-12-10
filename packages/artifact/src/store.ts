/**
 * F015 DR-005 —— `orkest-artifact` domain 的读写面：**先校验再写**（静默失效 #11 同理）。
 *
 * 上游 domain 的 `put` 不校验 schema：坏值照样落盘、本进程读得到，重启后被当作缺失——数据静默消失。所以一切写入只经
 * {@link ArtifactStore.put}：按表的 zod schema 解析通过才 `put`，不通过即抛错、介质不变。
 *
 * - 读是同步的（上游 domain 读内存）；`open()` 之前与 `close()` 之后读写一律结构化失败，不静默返回空。
 * - 持锁后才打开（与 executor-shared 的 F033-CODE-028 同口径）：profile 里有 `orkestInstanceLock` 时先取锁，被拒的实例不碰数据根。
 * - 卸载只关域句柄：本模块不提供删除接口（FR-012：卸载后历史可读）。
 * - `beforeDomainClose`：域句柄与其存储单元无论被谁关（本 store、上游 facility 卸载时的 closeAll、后端卸载）都先等它
 *   （插件串行队列里的在途写入落完再关；与 executor-shared / core-storage 的同名闸同一做法，插件之间不共享实现，#5）。
 */
import { ARTIFACT_DOMAIN_SPEC, ARTIFACT_TABLES, ARTIFACT_UNIT, artifactRecordSchemas, recordKeyOf } from './schema.ts'
import type { ArtifactRecord, ArtifactRecordOf, ArtifactTable, RevisionRecord, UnregisteredRecord } from './schema.ts'

/** `ctx.storageDomain` 的最小面。 */
export interface DomainFacilityLike {
  open(spec: unknown): Promise<unknown>
}

/** core-storage 的实例锁（结构类型，不 value-import 别的插件）。 */
export interface InstanceLockLike {
  acquire(): Promise<{ readonly ok: true } | { readonly ok: false; readonly message: string }>
}

export interface ArtifactStoreOptions {
  /** 现取实例锁（装载顺序不定）；没有锁服务时直接打开。 */
  readonly lock?: () => InstanceLockLike | undefined
  readonly beforeDomainClose?: () => Promise<void>
}

export interface ArtifactStore {
  open(): Promise<void>
  close(): Promise<void>
  artifact(id: string): ArtifactRecord | undefined
  artifacts(taskId?: string): readonly ArtifactRecord[]
  revision(artifactId: string, rev: number): RevisionRecord | undefined
  /** 某 Artifact 的全部 revision（按 rev 升序）；不给 id 时为全部。 */
  revisions(artifactId?: string): readonly RevisionRecord[]
  revisionByKey(idempotencyKey: string): RevisionRecord | undefined
  unregistered(taskId?: string): readonly UnregisteredRecord[]
  unregisteredByKey(idempotencyKey: string): UnregisteredRecord | undefined
  /** 先校验再写：不通过 schema 即抛错，介质不变。 */
  put<T extends ArtifactTable>(table: T, record: ArtifactRecordOf[T]): Promise<void>
}

/** 带幂等键的表。 */
type KeyedTable = 'revisions' | 'unregistered'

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
export function parseRecord<T extends ArtifactTable>(table: T, raw: unknown, key: string): ArtifactRecordOf[T] {
  const parsed = artifactRecordSchemas[table].safeParse(raw)
  if (!parsed.success) {
    const issues = parsed.error.issues.map(i => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ')
    throw new Error(`${ARTIFACT_UNIT}: ${table} 记录 "${key}" 不符合 schema（${issues}）`)
  }
  return parsed.data as ArtifactRecordOf[T]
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

export function createArtifactStore(facility: DomainFacilityLike, options: ArtifactStoreOptions = {}): ArtifactStore {
  let domain: DomainHandleLike | undefined
  let tables: Record<ArtifactTable, TableLike> | undefined
  let opening: Promise<void> | undefined

  const require = (): Record<ArtifactTable, TableLike> => {
    if (tables === undefined) throw new Error(`${ARTIFACT_UNIT}: store is not open (call open() before reading or writing)`)
    return tables
  }
  const all = <T extends ArtifactTable>(table: T): ArtifactRecordOf[T][] => {
    const out: ArtifactRecordOf[T][] = []
    for (const [key, raw] of require()[table].entries()) out.push(parseRecord(table, raw, key))
    return out
  }
  // 幂等键 → 记录键的内存索引（F015-CODE-017：启动对账逐条查幂等键，不能每次全表扫描、逐条解析）。首次查找时一次扫描建成，
  // 之后随 put 更新（写入只经 put，#11）；关闭即丢弃，重开从介质重建。
  let byKey: Partial<Record<KeyedTable, Map<string, string>>> = {}
  const indexOf = (table: KeyedTable): Map<string, string> => {
    const source = require()[table]
    let index = byKey[table]
    if (index === undefined) {
      index = new Map()
      for (const [key, raw] of source.entries()) index.set(parseRecord(table, raw, key).idempotency_key, key)
      byKey[table] = index
    }
    return index
  }
  const byIdempotencyKey = <T extends KeyedTable>(table: T, idempotencyKey: string): ArtifactRecordOf[T] | undefined => {
    const key = indexOf(table).get(idempotencyKey)
    if (key === undefined) return undefined
    const raw = require()[table].get(key)
    return raw === undefined ? undefined : parseRecord(table, raw, key)
  }

  const doOpen = async (): Promise<void> => {
    const lock = options.lock?.()
    if (lock !== undefined) {
      const acquired = await lock.acquire()
      if (!acquired.ok) throw new Error(`${ARTIFACT_UNIT}: 存储域未打开：${acquired.message}`)
    }
    const opened: unknown = await facility.open(ARTIFACT_DOMAIN_SPEC)
    if (opened === null || typeof opened !== 'object' || typeof (opened as DomainHandleLike).table !== 'function') {
      throw new Error(`${ARTIFACT_UNIT}: storageDomain.open() 没有返回 domain 句柄`)
    }
    const handle = opened as DomainHandleLike
    const gate = options.beforeDomainClose
    if (gate !== undefined) {
      // 依赖上游 `DomainImpl` 的 `unit` 字段（后端卸载直接关它）；字段不在时只闸句柄。
      gateClose(handle, gate)
      const unit = (handle as { unit?: unknown }).unit
      if (unit !== null && typeof unit === 'object' && typeof (unit as { close?: unknown }).close === 'function') gateClose(unit as { close(): Promise<void> }, gate)
    }
    tables = {
      artifacts: handle.table(ARTIFACT_TABLES.artifacts) as TableLike,
      revisions: handle.table(ARTIFACT_TABLES.revisions) as TableLike,
      unregistered: handle.table(ARTIFACT_TABLES.unregistered) as TableLike,
    }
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
      // 先摘引用：close 期间到达的读写必须失败，而不是写进正在拆的域。只关句柄，不删数据（FR-012）。
      domain = undefined
      tables = undefined
      byKey = {}
      if (handle !== undefined) await handle.close()
    },

    artifact(id) {
      const raw = require().artifacts.get(id)
      return raw === undefined ? undefined : parseRecord('artifacts', raw, id)
    },

    artifacts(taskId) {
      return all('artifacts').filter(a => taskId === undefined || a.task_id === taskId)
    },

    revision(artifactId, rev) {
      const key = recordKeyOf('revisions', { artifact_id: artifactId, rev } as RevisionRecord)
      const raw = require().revisions.get(key)
      return raw === undefined ? undefined : parseRecord('revisions', raw, key)
    },

    revisions(artifactId) {
      return all('revisions').filter(r => artifactId === undefined || r.artifact_id === artifactId).sort((a, b) => a.rev - b.rev)
    },

    revisionByKey(idempotencyKey) {
      return byIdempotencyKey('revisions', idempotencyKey)
    },

    unregistered(taskId) {
      return all('unregistered').filter(u => taskId === undefined || u.task_id === taskId)
    },

    unregisteredByKey(idempotencyKey) {
      return byIdempotencyKey('unregistered', idempotencyKey)
    },

    async put(table, record) {
      const key = recordKeyOf(table, record)
      const parsed = parseRecord(table, record, key)
      await require()[table].put(key, parsed)
      if (table === 'revisions' || table === 'unregistered') byKey[table as KeyedTable]?.set((parsed as RevisionRecord | UnregisteredRecord).idempotency_key, key)
    },
  }
}
