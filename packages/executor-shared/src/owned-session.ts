/**
 * T010 / DR-001 / DR-003 —— 执行器自有存储域 `orkest-executor`：**哪些 dsh 会话由 Orkest 拥有**。
 *
 * 这张记录表是重启后决定「claim 哪些会话」的**唯一依据**（DR-001）。因此：
 *
 * - **不存执行组合快照**（DQ-002）：组合快照的唯一 owner 是 Dispatch（system-design §3.4）。
 *   在这里再存一份要多一处对账，还会诱发「恢复时顺手用记着的那个模型」——历史组合悄悄决定
 *   未来轮次。恢复时的模型由调用方显式给定。
 * - **不存凭据、不存会话正文**：正文在 dsh session 日志里，这里只存引用（纪律一）。
 * - **卸载插件不删数据**（DR-003）：`close()` 只关域句柄；本模块**不提供**删除接口，
 *   也没有任何 `delete()` 调用点。
 * - **本域是权威数据，故 `invalidRecords` 保持默认的「拒绝」**，不选 `backup-and-skip`：
 *   静默跳过一条所有权记录 = 那个会话在重启后再也不会被接管，而且没有报错。
 * - **静默失效清单 2**：本域**新增字段一律 optional**。旧记录过不了新 schema 会被
 *   `invalidRecords: 'backup-and-skip'` 备份并跳过——等于历史数据消失，升版本号救不了。
 *   首个 schema 无 migration；`schemaVersion` 随记录写入，为将来判别留位。
 */

import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { APPROVAL_TIERS, type ApprovalTier } from '@qiaozhi/orkest-contracts'
import { z } from 'zod'

/**
 * 域的逻辑名（DR-001 / design §3 的写法），也是对外报错与路由配置里引用的名字。
 *
 * ⚠️ 它**不是**落盘的单元名：dsh 的 `UNIT_NAME_RE = /^[a-z][a-z0-9_]*$/` 不允许连字符，
 * `defineDomain` 会在模块加载时直接抛错。持久化标识是 {@link OWNED_SESSION_UNIT}。
 */
export const OWNED_SESSION_DOMAIN = 'orkest-executor'

/**
 * 持久化单元名（= 介质上的文件名 / SQL 标识段）。由逻辑名确定性派生，**改名等于让已落盘
 * 记录变成读不到也不报错的孤儿**，故用测试锁死字面量 `orkest_executor`。
 */
export const OWNED_SESSION_UNIT = OWNED_SESSION_DOMAIN.replaceAll('-', '_')

/** 首个 schema 版本；`OwnedSessionRecord.schemaVersion` 写它。 */
const OWNED_SESSION_SCHEMA_VERSION = 1

/**
 * 表名同属持久化布局，改名同样会让历史记录静默读不到（测试锁死 `owned_sessions`）。
 */
const OWNED_SESSION_TABLE = 'owned_sessions'

/** 会话所有权状态（spec §5 生命周期：`none → claimed → registered → … → released`）。 */
export type OwnedSessionState = 'claimed' | 'registered' | 'released'

/**
 * 一条所有权记录：design §3 的六个字段 + `schemaVersion`（+ 可选的 CLI 侧会话 id）。
 * **没有组合快照**（DQ-002）。时间戳是 epoch 毫秒，由调用方传入（`now()`），便于离线回归
 * 与遥测对齐。
 */
export interface OwnedSessionRecord {
  /** dsh session id，主键。 */
  readonly sessionId: string
  /** 哪个适配器拥有；接管只需要这一个字段（design §10 DQ-002）。 */
  readonly executorId: string
  /** 哪个运行时拥有；v0.1 恒为本机。 */
  readonly runtimeId: string
  /**
   * CLI 侧会话标识（codex thread id / claude session id）：重启接管靠它做
   * `thread/resume` / `--resume`。**可选**——不是组合快照（不是模型/深度），旧记录没有它时
   * 接管必须明确失败，不得静默新起一个 CLI 会话。
   */
  readonly cliSessionId?: string
  /**
   * 启动请求的工作目录（F007 DR-001，所有执行器一律写）：接管时 `openForTakeover` 以它作为工作目录。
   * **可选**——F007 之前的记录没有它；Codex / Claude 缺省时接管沿用 `process.cwd()`，ACP 族缺省即明确失败。
   */
  readonly workspace?: string
  /**
   * 成员进程**实际拉起时**的审批档（F018 design §3；字段名按 design 的 snake_case）：首次 open、复活、接管每次拉起都写入。
   * 不带 `opts` 的对账接管按它拉起（缺省 `standard`）；Core 拿它与本次交付的档位比对，判「当前进程仍按旧策略」。
   * **可选**——F018 之前的记录没有它（静默失效 #2）。
   */
  readonly launch_approval_tier?: ApprovalTier
  /** F040 FR-008：成员进程实际拉起时的 CLI 主版本。 */
  readonly launch_major?: number
  /** F055-CODE-007：会话创建时受管 CLI 家族的生命周期代次（用于直接续派/接管代次校验）。 */
  readonly lifecycle_generation?: number
  /** 观测状态；`released` 表示本进程/插件已释放，启动 claim 跳过它。 */
  readonly state: OwnedSessionState
  /** 写这条记录时的 schema 版本（当前恒为 1）。 */
  readonly schemaVersion: number
  /** 首次记录时间（创建时间是历史事实，后续观测不得重写）。 */
  readonly createdAt: number
  /** 最后一次观测时间（claim / 接管 / 释放都会推进）。 */
  readonly lastObservedAt: number
}

/**
 * 所有权记录的读写面。所有方法都异步：真实实现在 dsh 域上，写要等后端落盘。
 *
 * 生命周期：`open()` 后方可读写；`close()` 后所有方法**结构化失败**（不得静默返回空——
 * 「读到空」与「没打开」是两件完全不同的事）。
 */
export interface OwnedSessionStore {
  open(): Promise<void>
  close(): Promise<void>
  get(sessionId: string): Promise<OwnedSessionRecord | undefined>
  list(): Promise<readonly OwnedSessionRecord[]>
  upsert(record: OwnedSessionRecord): Promise<void>
  markState(sessionId: string, state: OwnedSessionState, observedAt: number): Promise<void>
}

/**
 * `ctx.storageDomain` 的最小面（只用到 `open(spec)`）。
 *
 * 刻意不 import Cordis 的 `Context`：本模块是库，测试与离线回归用替身即可覆盖全部行为。
 */
export interface DomainFacilityLike {
  open(spec: unknown): Promise<unknown>
}

/** 记录 schema。**将来加字段一律 `.optional()`**（静默失效清单 2），并同步 `schemaVersion`。导出只供 `tools/check-storage-optional.mjs` 内省（F033 T010）。 */
export const ownedSessionRecordSchema = z.object({
  sessionId: z.string().min(1),
  executorId: z.string().min(1),
  runtimeId: z.string().min(1),
  cliSessionId: z.string().min(1).optional(),
  workspace: z.string().min(1).optional(),
  launch_approval_tier: z.enum(APPROVAL_TIERS).optional(),
  launch_major: z.number().int().optional(),
  lifecycle_generation: z.number().int().min(1).optional(),
  state: z.enum(['claimed', 'registered', 'released']),
  schemaVersion: z.number().int().min(0),
  createdAt: z.number(),
  lastObservedAt: z.number(),
})

/** 域声明：模块加载即校验名字与版本，配置写错不会拖到第一次落盘才炸。 */
const ownedSessionSpec = defineDomain({
  name: OWNED_SESSION_UNIT,
  version: 1,
  tables: { [OWNED_SESSION_TABLE]: domainTable<string, OwnedSessionRecord>(ownedSessionRecordSchema) },
})

/** 域句柄中本模块用到的部分（facility 返回 `unknown`，在此一处收窄）。 */
interface DomainTableLike {
  get(key: string): unknown
  entries(): IterableIterator<[string, unknown]>
  put(key: string, value: unknown): Promise<void>
  update(key: string, fn: (current: unknown) => unknown): Promise<unknown>
}

interface DomainHandleLike {
  table(name: string): unknown
  close(): Promise<void>
}

/**
 * 一条记录的反序列化边界：不匹配即抛，不返回半个对象。
 * @param raw - 介质上的原始记录。
 * @param key - 出错时用于定位的键。
 * @returns 通过 schema 的记录（多余字段被剥离，见静默失效清单 2）。
 */
function parseRecord(raw: unknown, key: string): OwnedSessionRecord {
  const parsed = ownedSessionRecordSchema.safeParse(raw)
  if (!parsed.success) {
    throw new Error(`${OWNED_SESSION_UNIT}: record "${key}" does not match the owned-session schema: ${parsed.error.message}`)
  }
  return parsed.data
}

/**
 * 构造一条新记录：进程取得写所有权后的初始状态就是 `claimed`。
 * @param sessionId - dsh session id（主键）。
 * @param executorId - 拥有该会话的适配器 id。
 * @param runtimeId - 拥有该会话的运行时 id。
 * @param at - 观测时间（epoch 毫秒）。
 * @param cliSessionId - CLI 侧会话标识（codex thread id / claude session id）；拿不到就省略，
 *   此时接管会明确失败而不是新起一个 CLI 会话。
 * @param workspace - 启动请求的工作目录（F007 DR-001）；不知道就省略。
 * @returns 可直接 `upsert` 的记录（未提供 `cliSessionId` / `workspace` 时**不带这两个键**，便于旧记录与
 *   「尚未拿到」两种情形在存储层长得一样）。
 */
export function newOwnedSession(
  sessionId: string,
  executorId: string,
  runtimeId: string,
  at: number,
  cliSessionId?: string,
  workspace?: string,
): OwnedSessionRecord {
  return {
    sessionId,
    executorId,
    runtimeId,
    ...cliSessionId === undefined ? {} : { cliSessionId },
    ...workspace === undefined || workspace.length === 0 ? {} : { workspace },
    state: 'claimed',
    schemaVersion: OWNED_SESSION_SCHEMA_VERSION,
    createdAt: at,
    lastObservedAt: at,
  }
}

/**
 * 在给定的存储域设施上开一个所有权记录 store。
 *
 * `runtimeId` 是本 store 绑定的运行时：`upsert` 拒绝写别的运行时的记录（v0.1 恒为本机，
 * 写错 runtime 只可能是缺陷，必须当场红而不是落一条永远没人 claim 的记录）。
 * @param facility - `ctx.storageDomain`（或测试替身）。
 * @param runtimeId - 本 store 代表的运行时 id。
 * @returns 未打开的 store；调用方必须先 `open()`。
 */
/** {@link createOwnedSessionStore} 的选项。 */
export interface OwnedSessionStoreOptions {
  /**
   * BUG-20261007008：域句柄与其存储单元**无论被谁关**（本 store 的 `close()`、上游 storage-domain 卸载时的 `facility.closeAll()`、
   * storage-json 后端卸载时的 `backend.close()`）都先等它。宿主整体关停时这三者与本插件的卸载并行，不等就会让「释放仅 claim 的会话」
   * 写 released 时撞上「domain is closed」。抛错按已等完处理。与 core-storage `store.ts` 的同名闸同一做法（插件之间不共享实现，#5）。
   */
  readonly beforeDomainClose?: () => Promise<void>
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

export function createOwnedSessionStore(facility: DomainFacilityLike, runtimeId: string, options: OwnedSessionStoreOptions = {}): OwnedSessionStore {
  let domain: DomainHandleLike | undefined
  let table: DomainTableLike | undefined

  const requireTable = (): DomainTableLike => {
    if (table === undefined) {
      throw new Error(`${OWNED_SESSION_UNIT}: store is not open (call open() before reading or writing)`)
    }
    return table
  }

  const readOne = (key: string): unknown => requireTable().get(key)

  return {
    async open(): Promise<void> {
      if (domain !== undefined) return
      const opened: unknown = await facility.open(ownedSessionSpec)
      if (opened === null || typeof opened !== 'object' || typeof (opened as DomainHandleLike).table !== 'function') {
        throw new Error(`${OWNED_SESSION_UNIT}: storageDomain.open() did not return a domain handle (missing table())`)
      }
      const handle = opened as DomainHandleLike
      const candidate: unknown = handle.table(OWNED_SESSION_TABLE)
      if (candidate === null || typeof candidate !== 'object'
        || typeof (candidate as DomainTableLike).put !== 'function'
        || typeof (candidate as DomainTableLike).update !== 'function') {
        throw new Error(`${OWNED_SESSION_UNIT}: domain has no usable "${OWNED_SESSION_TABLE}" table`)
      }
      const gate = options.beforeDomainClose
      if (gate !== undefined) {
        // 域句柄（closeAll 调它）与底下的存储单元（后端 close 直接关它，上游 `DomainImpl` 的 `unit` 字段）都过闸；
        // 依赖上游内部字段，由 `apply-wiring.test.ts` 的整体关停用例（真实组件）锁住，上游一改即红。
        gateClose(handle, gate)
        const unit = (handle as { unit?: unknown }).unit
        if (unit !== null && typeof unit === 'object' && typeof (unit as { close?: unknown }).close === 'function') gateClose(unit as { close(): Promise<void> }, gate)
      }
      table = candidate as DomainTableLike
      domain = handle
    },

    async close(): Promise<void> {
      const handle = domain
      // 先摘掉引用：close 期间到达的读写必须失败，而不是写进一个正在拆的域。
      domain = undefined
      table = undefined
      // DR-003：只释放域句柄。这里没有 delete、没有清表，数据留在介质上。
      if (handle === undefined) return
      await handle.close()
    },

    async get(sessionId: string): Promise<OwnedSessionRecord | undefined> {
      const raw = readOne(sessionId)
      return raw === undefined ? undefined : parseRecord(raw, sessionId)
    },

    async list(): Promise<readonly OwnedSessionRecord[]> {
      const records: OwnedSessionRecord[] = []
      for (const [key, raw] of requireTable().entries()) records.push(parseRecord(raw, key))
      return records
    },

    async upsert(record: OwnedSessionRecord): Promise<void> {
      const parsed = parseRecord(record, record.sessionId)
      if (parsed.runtimeId !== runtimeId) {
        throw new Error(
          `${OWNED_SESSION_UNIT}: refusing to record session "${parsed.sessionId}" for runtime `
          + `"${parsed.runtimeId}" on a store bound to "${runtimeId}"`,
        )
      }
      await requireTable().put(parsed.sessionId, parsed)
    },

    async markState(sessionId: string, state: OwnedSessionState, observedAt: number): Promise<void> {
      const current = readOne(sessionId)
      if (current === undefined) {
        throw new Error(`${OWNED_SESSION_UNIT}: cannot mark unknown session "${sessionId}" as ${state}`)
      }
      // createdAt 是历史事实：只推进 state 与 lastObservedAt。
      await requireTable().update(sessionId, existing => ({
        ...parseRecord(existing, sessionId),
        state,
        lastObservedAt: observedAt,
      }))
    },
  }
}
