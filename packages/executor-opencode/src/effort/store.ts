/**
 * OpenCode 深度目录的持久化（F040 FR-004 / DR-001 / design §3）：执行器自有 domain `orkest_executor_opencode`。
 *
 * - `model_efforts`：键 `<主版本>:<provider/model>`（同一模型两版本档位不同，DQ-003）；`efforts` 已剔除 OpenCode 的
 *   `default` 哨兵（空数组 = 无深度）；`default_effort` 只在 OpenCode 明确给出时写（两版本现都不给）；`read_at` 只内部用。
 * - `probe_sessions`：只读探测会话的待删记录（`session/new` 返回即写，删掉即删记录；F040-DOC-003）。
 * 字段一律 optional（静默失效 #2）；读不出的记录由上游 `backup-and-skip` 跳过，等于「没缓存」、下次补读（NFR-002）。
 * 存储设施缺失或打不开时退回进程内缓存并告警（深度目录是便利，不阻塞派工）。
 */

import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import type { ModelEfforts } from '@qiaozhi/orkest-contracts'
import { z } from 'zod'

import type { OpencodeMajor } from '../version.ts'

/** 持久化单元名（改名 = 历史缓存变孤儿；测试锁死字面量）。 */
export const EFFORT_UNIT = 'orkest_executor_opencode'

/** OpenCode 在 `thought_level` 列表末尾放的哨兵档（含义同「默认」，不进组合标识，F040-DOC-009）。 */
export const DEFAULT_SENTINEL = 'default'

/** 表 schema；**加字段一律 `.optional()`**（静默失效 #2）。导出供 `tools/check-storage-optional.mjs` 内省。 */
export const effortRecordSchemas = {
  model_efforts: z.object({
    efforts: z.array(z.string()).optional(),
    default_effort: z.string().optional(),
    read_at: z.string().optional(),
    source: z.enum(['probe', 'session']).optional(),
  }),
  probe_sessions: z.object({
    major: z.number().int().optional(),
    cwd: z.string().optional(),
    created_at: z.string().optional(),
    attempts: z.number().int().optional(),
  }),
}

export type ModelEffortRecord = z.infer<typeof effortRecordSchemas.model_efforts>
export type ProbeSessionRecord = z.infer<typeof effortRecordSchemas.probe_sessions>

/** 域声明：缓存可再读出，读不懂的记录备份并跳过（不让插件起不来）。 */
export const EFFORT_DOMAIN_SPEC = defineDomain({
  name: EFFORT_UNIT,
  version: 1,
  compatibleVersions: [],
  invalidRecords: 'backup-and-skip',
  tables: {
    model_efforts: domainTable<string, ModelEffortRecord>(effortRecordSchemas.model_efforts),
    probe_sessions: domainTable<string, ProbeSessionRecord>(effortRecordSchemas.probe_sessions),
  },
})

/** 存储设施（`ctx.storageDomain` 或测试替身）。 */
export interface DomainFacilityLike {
  open(spec: unknown): Promise<unknown>
}

interface TableLike {
  get(key: string): unknown
  entries(): IterableIterator<[string, unknown]>
  put(key: string, value: unknown): Promise<void>
  delete?(key: string): Promise<unknown>
}

/** 剔除 `default` 哨兵，保留 OpenCode 原值原顺序、去重。 */
export function stripDefault(values: readonly string[]): string[] {
  return [...new Set(values.filter(v => v !== DEFAULT_SENTINEL && v.trim() !== ''))]
}

const keyOf = (major: OpencodeMajor, model: string): string => `${String(major)}:${model}`

/** 深度目录的读写面。 */
export interface EffortStore {
  /** 当前主版本的缓存 → `modelEfforts`（没有记录的模型不出键：契约「缺键 = 未知、不猜」）。 */
  efforts(major: OpencodeMajor): ModelEfforts
  /** 给定模型里还没有该主版本缓存的。 */
  missing(major: OpencodeMajor, models: readonly string[]): string[]
  /** 写一个模型的档位（`values` 为 OpenCode 原值，自动剔除 `default`）。 */
  put(major: OpencodeMajor, model: string, values: readonly string[], source: 'probe' | 'session'): Promise<void>
  /** 待删的探测会话。 */
  probeSessions(): [string, ProbeSessionRecord][]
  rememberProbeSession(id: string, record: ProbeSessionRecord): Promise<void>
  forgetProbeSession(id: string): Promise<void>
}

/**
 * @param facility - 存储设施（缺省 = 只在进程内缓存）。
 * @param log - 告警出口。
 */
export async function openEffortStore(facility: DomainFacilityLike | undefined, log: (message: string) => void = () => undefined): Promise<EffortStore> {
  let efforts: TableLike | undefined
  let probes: TableLike | undefined
  if (facility !== undefined) {
    try {
      const handle = (await facility.open(EFFORT_DOMAIN_SPEC)) as { table(name: string): TableLike }
      efforts = handle.table('model_efforts')
      probes = handle.table('probe_sessions')
    } catch (error) {
      log(`[orkest] OpenCode 深度目录存储打不开，退回进程内缓存（重启后重读）：${error instanceof Error ? error.message : String(error)}`)
    }
  }
  return createEffortStore(efforts ?? memoryTable(), probes ?? memoryTable(), log)
}

/** 只在进程内的深度目录（存储设施缺失 / 测试）。 */
export function memoryEffortStore(log: (message: string) => void = () => undefined): EffortStore {
  return createEffortStore(memoryTable(), memoryTable(), log)
}

/** 进程内表（存储不可用 / 测试）。 */
export function memoryTable(): TableLike {
  const rows = new Map<string, unknown>()
  return { get: key => rows.get(key), entries: () => rows.entries(), put: async (key, value) => { rows.set(key, value) }, delete: async key => rows.delete(key) }
}

function createEffortStore(efforts: TableLike, probes: TableLike, log: (message: string) => void): EffortStore {
  const write = async (what: string, run: () => Promise<unknown>): Promise<void> => {
    try {
      await run()
    } catch (error) {
      log(`[orkest] OpenCode 深度目录写入失败（${what}）：${error instanceof Error ? error.message : String(error)}`)
    }
  }
  return {
    efforts(major) {
      const out: Record<string, { readonly efforts: readonly string[]; readonly defaultEffort?: string }> = {}
      const prefix = `${String(major)}:`
      for (const [key, raw] of efforts.entries()) {
        if (!key.startsWith(prefix)) continue
        const record = raw as ModelEffortRecord
        if (record.efforts === undefined) continue
        out[key.slice(prefix.length)] = record.default_effort === undefined ? { efforts: record.efforts } : { efforts: record.efforts, defaultEffort: record.default_effort }
      }
      return out
    },
    missing(major, models) {
      return models.filter(model => (efforts.get(keyOf(major, model)) as ModelEffortRecord | undefined)?.efforts === undefined)
    },
    put(major, model, values, source) {
      const record: ModelEffortRecord = { efforts: stripDefault(values), read_at: new Date().toISOString(), source }
      return write(`${model} 的档位`, () => efforts.put(keyOf(major, model), record))
    },
    probeSessions: () => [...probes.entries()].map(([id, raw]) => [id, raw as ProbeSessionRecord]),
    rememberProbeSession: (id, record) => write(`探测会话 ${id}`, () => probes.put(id, record)),
    forgetProbeSession: id => write(`删除探测会话记录 ${id}`, async () => { await probes.delete?.(id) }),
  }
}
