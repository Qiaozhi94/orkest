/**
 * BUG-20261012001 —— Core 服务是否真的在跑。浏览器半边的 `remote.orkest*` 命名空间由描述符生成、总是在；`orkest-core-service`
 * 行停在 pending（缺执行器共享层等 dsh 运行前置）时，网关对每次调用答 `gateway/service-unavailable`，任务列表的推送就一直重试，
 * 界面停在「正在读取任务…」。这里探测一次读端点：网关说服务不在即判不可用，按 dsh 插件清单（`remote.pluginInventory`）点名
 * 缺的行，定时重探；恢复后重读任务列表。前置缺失必须显式失败（与静默失效清单 #6 同族）。
 * @module @qiaozhi/orkest-core-ui/client/core-readiness
 */

/** dsh 插件清单的一行（`remote.pluginInventory.list()` 的 `entries[]`，只取用到的字段）。 */
export interface InventoryEntry {
  readonly entryId: string
  readonly moduleName: string
  readonly enabled: boolean
  readonly fiberPhase: 'pending' | 'loading' | 'active' | 'failed' | 'unloading' | null
}

export const CORE_SERVICE_MODULE = '@qiaozhi/orkest-core-service'

/**
 * `orkest-core-service` 的 `inject` 里由 Orkest 包提供的服务，及提供它们的行。`sessionPersistence` 由 dsh 自带的会话持久化行
 * 提供，不在此列（缺它时按通用说明处理）。F041 起执行器共享层是 Core bundle 自己的行（design §2.4），照旧在此点名；dsh 原生成员
 * 执行器也随 Core 装载，但 core-service 不依赖它提供的任何服务（它不可用只影响原生组合，Core 照常），所以不在此列。
 */
export const CORE_PROVIDERS: readonly { readonly moduleName: string; readonly services: readonly string[] }[] = [
  { moduleName: '@qiaozhi/orkest-core-storage', services: ['orkestCoreStorage'] },
  { moduleName: '@qiaozhi/orkest-executor-shared', services: ['orkestExecutors', 'orkestRuntimes'] },
]

/** 一行没就绪的原因：没装、被停用、启动失败、自己也在等依赖。 */
export type RowProblem = 'absent' | 'disabled' | 'failed' | 'pending'

export interface MissingRow {
  readonly moduleName: string
  readonly services: readonly string[]
  readonly problem: RowProblem
}

export interface CoreDiagnosis {
  /** 插件清单读到了没有（读不到时只给通用说明）。 */
  readonly inventoryKnown: boolean
  /** Core 服务行自身的状态。 */
  readonly core: 'absent' | 'disabled' | 'failed' | 'pending' | 'other' | 'unknown'
  readonly missing: readonly MissingRow[]
}

export type CoreReadinessState =
  | { readonly status: 'checking' }
  | { readonly status: 'ready' }
  | { readonly status: 'unavailable'; readonly diagnosis: CoreDiagnosis }

/** 网关说服务不在（`gateway/service-unavailable`）。Core 门控的 `not_ready` 等业务拒绝、断线都不算。 */
export function isServiceUnavailable(error: unknown): boolean {
  const detail = (error as { detail?: unknown } | undefined)?.detail
  return typeof detail === 'object' && detail !== null && (detail as { code?: unknown }).code === 'gateway/service-unavailable'
}

/** Core 自己答了业务拒绝（门控的 `not_ready` / `instance_locked` 等）：服务在，只是暂不可用——不归本模块管。 */
export function isCoreAnswer(error: unknown): boolean {
  const detail = (error as { detail?: unknown } | undefined)?.detail
  return typeof detail === 'object' && detail !== null && (detail as { ok?: unknown }).ok === false && typeof (detail as { code?: unknown }).code === 'string'
}

function problemOf(row: InventoryEntry | undefined): RowProblem | undefined {
  if (row === undefined) return 'absent'
  if (!row.enabled) return 'disabled'
  if (row.fiberPhase === 'failed') return 'failed'
  if (row.fiberPhase === 'pending') return 'pending'
  return undefined
}

/** 由插件清单派生诊断；`undefined` = 清单读不到。 */
export function diagnoseCore(entries: readonly InventoryEntry[] | undefined): CoreDiagnosis {
  if (entries === undefined) return { inventoryKnown: false, core: 'unknown', missing: [] }
  const find = (moduleName: string): InventoryEntry | undefined => entries.find(e => e.moduleName === moduleName)
  const missing = CORE_PROVIDERS.flatMap(p => {
    const problem = problemOf(find(p.moduleName))
    return problem === undefined ? [] : [{ moduleName: p.moduleName, services: p.services, problem }]
  })
  return { inventoryKnown: true, core: problemOf(find(CORE_SERVICE_MODULE)) ?? 'other', missing }
}

const ROW_PROBLEM: Readonly<Record<RowProblem, string>> = {
  absent: '当前 profile 没装这一行',
  disabled: '这一行被停用了',
  failed: '这一行启动失败（原因见 dsh 启动日志）',
  pending: '这一行自己也在等依赖（见 dsh 启动日志）',
}

const CORE_PROBLEM: Readonly<Record<CoreDiagnosis['core'], string | undefined>> = {
  absent: `Core 服务行（${CORE_SERVICE_MODULE}）不在当前 profile 里：Orkest Core bundle 没装。`,
  disabled: `Core 服务行（${CORE_SERVICE_MODULE}）被停用了。`,
  failed: `Core 服务行（${CORE_SERVICE_MODULE}）启动失败，原因见 dsh 启动日志。`,
  pending: undefined,
  other: undefined,
  unknown: undefined,
}

/** 诊断条目（纯函数，便于断言）。 */
export function diagnosisLines(d: CoreDiagnosis): readonly string[] {
  const core = CORE_PROBLEM[d.core]
  const rows = d.missing.map(m => `${m.moduleName}（提供 ${m.services.join('、')}）：${ROW_PROBLEM[m.problem]}`)
  if (core !== undefined) return [core, ...rows]
  if (rows.length > 0) return rows
  return [d.inventoryKnown
    ? 'Orkest 自己的依赖行都在，缺的是 dsh 自带的服务（如会话持久化），见 dsh 启动日志。'
    : '读不到 dsh 插件清单，无法点名缺哪一行；dsh 启动日志里有完整列表。']
}

export interface CoreReadinessDeps {
  /** 读一个轻量读端点；Core 不在时抛 {@link isServiceUnavailable} 认得的错。 */
  probe(): Promise<unknown>
  /** 读插件清单；宿主没有它时返回 undefined。 */
  inventory(): Promise<readonly InventoryEntry[] | undefined>
  /** 从不可用恢复到可用（重读任务列表）。 */
  onRecovered(): void
  /** 排一次重探，返回取消函数（测试替换）。 */
  schedule?(fn: () => void): () => void
}

export interface CoreReadiness {
  get(): CoreReadinessState
  subscribe(listener: () => void): () => void
  start(): void
  /** 立即重探（插件变化、用户点「重新检测」）。 */
  recheck(): void
  dispose(): void
}

export const RECHECK_MS = 5000

const defaultSchedule = (fn: () => void): (() => void) => {
  const t = setTimeout(fn, RECHECK_MS)
  return () => { clearTimeout(t) }
}

export function createCoreReadiness(deps: CoreReadinessDeps): CoreReadiness {
  const schedule = deps.schedule ?? defaultSchedule
  let state: CoreReadinessState = { status: 'checking' }
  let cancel: (() => void) | undefined
  let disposed = false
  let run = 0
  const listeners = new Set<() => void>()
  const set = (next: CoreReadinessState): void => {
    state = next
    for (const l of listeners) l()
  }
  const arm = (): void => { cancel?.(); cancel = schedule(() => { cancel = undefined; check() }) }
  const check = (): void => {
    if (disposed) return
    const mine = ++run
    const settleReady = (): void => {
      cancel?.(); cancel = undefined
      const was = state.status
      if (was !== 'ready') set({ status: 'ready' })
      if (was === 'unavailable') deps.onRecovered()
    }
    void deps.probe().then(
      () => { if (!disposed && mine === run) settleReady() },
      async (error: unknown) => {
        if (disposed || mine !== run) return
        if (isCoreAnswer(error)) { settleReady(); return }
        if (!isServiceUnavailable(error)) { arm(); return }
        const entries = await deps.inventory().catch(() => undefined)
        if (disposed || mine !== run) return
        set({ status: 'unavailable', diagnosis: diagnoseCore(entries) })
        arm()
      },
    )
  }
  return {
    get: () => state,
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener) } },
    start: check,
    recheck: check,
    dispose() { disposed = true; cancel?.(); cancel = undefined; listeners.clear() },
  }
}
