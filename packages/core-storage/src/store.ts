/**
 * T011 — Core 记录读写与 seq / sequence 分配（spec DR-003；design §3）。
 *
 * - 只做「按 id 读写 + 列出」，不含业务判断（design §2）。读是同步的（storage-domain 把全部
 *   记录读入内存并同步返回），写在 resolve 前持久化。
 * - key 取自记录自身的 id 字段，且必须 path-safe（T003 实测 `:` `/` `.` 写入即拒）；
 *   记录先过 schema 再写，不写半条。
 * - `seq` / `sequence` 由服务侧从内存计算（最大值 + 1），不依赖后端自增——domain 是 kv 表。
 * - **不提供删除接口**：历史引用不因任何原因被删除（spec §5 不变量）。
 * - 未 open / 已 close 时读写一律结构化失败：「读到空」与「没打开」是两件事。
 */
import { isPathSafeId } from '@qiaozhi/orkest-core-domain'
import type { CoreSnapshot } from '@qiaozhi/orkest-core-domain'
import type { z } from 'zod'

import { CORE_DOMAIN_SPEC, CORE_DOMAIN_UNIT, recordSchemas } from './schema.ts'
import type { CORE_TABLES } from './schema.ts'

/** `ctx.storageDomain` 的最小面：只用到 `open(spec)`（测试与离线回归可用替身）。 */
export interface DomainFacilityLike {
  open(spec: unknown): Promise<unknown>
}

export type CoreTable = (typeof CORE_TABLES)[number]
export type CoreRecordOf<T extends CoreTable> = z.infer<(typeof recordSchemas)[T]>

export interface CoreStore {
  open(): Promise<void>
  close(): Promise<void>
  get<T extends CoreTable>(table: T, key: string): CoreRecordOf<T> | undefined
  list<T extends CoreTable>(table: T): readonly CoreRecordOf<T>[]
  put<T extends CoreTable>(table: T, record: CoreRecordOf<T>): Promise<void>
  /** 该 Room 下一条消息的 `seq`：最大值 + 1，空 Room 为 1。 */
  nextMessageSeq(roomId: string): number
  /** 该 Dispatch 下一个 ExecutionRef 的 `sequence`：最大值 + 1，从 1 开始。 */
  nextExecutionSequence(dispatchId: string): number
  /** 全部业务表的当前内容，供 core-domain 的投影纯函数计算。 */
  snapshot(): CoreSnapshot
}

/** 每张表的主键字段（记录自描述，key 不另传）。 */
const KEY_FIELD: { readonly [T in CoreTable]: keyof CoreRecordOf<T> & string } = {
  tasks: 'task_id',
  rooms: 'room_id',
  participants: 'participant_id',
  messages: 'message_id',
  dispatches: 'dispatch_id',
  executions: 'execution_id',
  operations: 'operation_id',
  idempotency: 'idempotency_key',
  handoff_suggestions: 'id',
  combo_tiers: 'id',
  collab_meta_snapshots: 'id',
  coordinator_calls: 'id',
  approval_rules: 'rule_id',
  workspace_snapshots: 'execution_id',
  outputs: 'id',
  facets: 'id',
  acceptance_reports: 'id',
  task_goals: 'id',
  lifecycle_events: 'event_id',
  projects: 'project_id',
  repo_refs: 'repo_id',
  cli_lifecycle: 'family_id',
  cli_manifest: 'manifest_id',
  cli_accounts: 'record_id',
  cli_operations: 'op_id',
  model_recommend_rules: 'rule_id',
}

interface DomainTableLike {
  get(key: string): unknown
  entries(): IterableIterator<[string, unknown]>
  put(key: string, value: unknown): Promise<void>
}

interface DomainHandleLike {
  table(name: string): unknown
  close(): Promise<void>
}

function isTable(value: unknown): value is DomainTableLike {
  return value !== null && typeof value === 'object'
    && typeof (value as DomainTableLike).get === 'function'
    && typeof (value as DomainTableLike).entries === 'function'
    && typeof (value as DomainTableLike).put === 'function'
}

/** {@link createCoreStore} 的选项。 */
export interface CoreStoreOptions {
  /**
   * BUG-20261007008：域句柄与其存储单元**无论被谁关**（本 store 的 `close()`、上游 storage-domain 的 `closeAll()`、storage-json 后端的 `close()`）都先等它。
   * 上游的域表不绑使用方 fiber，宿主整体关停时 storage-domain 与 core-storage 并行卸载，`closeAll()` 不等 Core 归还租约就关域，
   * Core 在途交付的收尾写入撞上「domain is closed」。插件传入「等租约（有上限）」；抛错按已等完处理。
   */
  readonly beforeDomainClose?: () => Promise<void>
}

/** 把对象自己的 `close()` 换成「先等 `gate`（抛错按已等完）再关」；并发与重复调用合流为同一次。 */
function gateClose(target: { close(): Promise<void> }, gate: () => Promise<void>): void {
  const close = target.close.bind(target)
  let closing: Promise<void> | undefined
  target.close = () => (closing ??= (async () => {
    await gate().catch(() => undefined)
    await close()
  })())
}

export function createCoreStore(facility: DomainFacilityLike, options: CoreStoreOptions = {}): CoreStore {
  let domain: DomainHandleLike | undefined
  let tables: Map<CoreTable, DomainTableLike> | undefined

  const tableOf = (name: CoreTable): DomainTableLike => {
    const table = tables?.get(name)
    if (table === undefined) throw new Error(`${CORE_DOMAIN_UNIT}: store is not open (call open() before reading or writing)`)
    return table
  }

  const list = <T extends CoreTable>(name: T): CoreRecordOf<T>[] => {
    const out: CoreRecordOf<T>[] = []
    for (const [, value] of tableOf(name).entries()) out.push(value as CoreRecordOf<T>)
    return out
  }

  return {
    async open(): Promise<void> {
      if (domain !== undefined) return
      const opened: unknown = await facility.open(CORE_DOMAIN_SPEC)
      if (opened === null || typeof opened !== 'object' || typeof (opened as DomainHandleLike).table !== 'function') {
        throw new Error(`${CORE_DOMAIN_UNIT}: storageDomain.open() did not return a domain handle`)
      }
      const handle = opened as DomainHandleLike
      const map = new Map<CoreTable, DomainTableLike>()
      for (const name of Object.keys(KEY_FIELD) as CoreTable[]) {
        const table: unknown = handle.table(name)
        if (!isTable(table)) throw new Error(`${CORE_DOMAIN_UNIT}: domain has no usable "${name}" table`)
        map.set(name, table)
      }
      const gate = options.beforeDomainClose
      if (gate !== undefined) {
        // BUG-20261007008：宿主整体关停时有两条路会在 Core 收尾前关掉存储，都与 core-storage 的卸载并行——
        // storage-domain 卸载的 `facility.closeAll()` 调**这个域句柄**的 `close()`；storage-json 后端卸载的 `backend.close()`
        // 直接关**域底下的存储单元**（同一个对象，上游 `DomainImpl` 的 `unit` 字段）。两处都换成「先过闸再关」。
        // 依赖上游内部字段，由真实组件的回归用例锁住（`core-service/tests/host-shutdown.test.ts`：上游一改即红，不会静默）。
        gateClose(handle, gate)
        const unit = (handle as { unit?: unknown }).unit
        if (unit !== null && typeof unit === 'object' && typeof (unit as { close?: unknown }).close === 'function') gateClose(unit as { close(): Promise<void> }, gate)
      }
      domain = handle
      tables = map
    },

    async close(): Promise<void> {
      const handle = domain
      // 先摘引用：close 期间到达的读写必须失败，而不是写进一个正在拆的域。
      domain = undefined
      tables = undefined
      if (handle !== undefined) await handle.close()
    },

    get<T extends CoreTable>(name: T, key: string): CoreRecordOf<T> | undefined {
      return tableOf(name).get(key) as CoreRecordOf<T> | undefined
    },

    list,

    async put<T extends CoreTable>(name: T, record: CoreRecordOf<T>): Promise<void> {
      const table = tableOf(name)
      const parsed = recordSchemas[name].parse(record) as CoreRecordOf<T>
      const key = String((parsed as Record<string, unknown>)[KEY_FIELD[name]])
      if (!isPathSafeId(key)) {
        throw new Error(`${CORE_DOMAIN_UNIT}: ${name} key "${key}" is not path-safe ([a-zA-Z0-9_-]+)`)
      }
      await table.put(key, parsed)
    },

    nextMessageSeq(roomId: string): number {
      let max = 0
      for (const m of list('messages')) if (m.room_id === roomId && m.seq > max) max = m.seq
      return max + 1
    },

    nextExecutionSequence(dispatchId: string): number {
      let max = 0
      for (const e of list('executions')) if (e.dispatch_id === dispatchId && e.sequence > max) max = e.sequence
      return max + 1
    },

    snapshot(): CoreSnapshot {
      return {
        tasks: list('tasks'),
        rooms: list('rooms'),
        participants: list('participants'),
        messages: list('messages'),
        dispatches: list('dispatches'),
        executions: list('executions'),
        operations: list('operations'),
        handoffSuggestions: list('handoff_suggestions'),
        comboTiers: list('combo_tiers'),
        coordinatorCalls: list('coordinator_calls'),
        projects: list('projects'),
      }
    },
  }
}
