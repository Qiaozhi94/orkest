/**
 * F014 T018（spec FR-002 / FR-003；design §2「tab 三态在浏览器侧合成」）——运行时工作面的 tab 集合与计数。
 *
 * 服务端的运行时视图只含已加载的执行器；停用 / 启动失败的执行器只在 dsh 插件清单里（只在浏览器侧可用，服务端不新增对 `loader` 的依赖）。
 * 这里用已知执行器插件目录把清单条目映射回执行器，与已加载的求并。计数不进视图：概览、适配器表、tab 栏共用这一次结果（FR-003，全站唯一定义）。
 */
import { AGY_FAMILY_ID, CODEX_FAMILY_ID, EXECUTOR_PLUGIN_CATALOG, codexAccountOfExecutor, isAgyFamily } from '@qiaozhi/orkest-contracts'

export const NATIVE_TAB_KEY = 'dsh-native'

/**
 * 执行器所在的运行时 tab（F050 UX-002 / F054 UX-001）：agy 和 Codex 各自按家族合并账号。
 * @param executorId - 执行器 id。
 */
export function runtimeTabKeyOf(executorId: string): string {
  if (codexAccountOfExecutor(executorId) !== undefined) return CODEX_FAMILY_ID
  return isAgyFamily(executorId) ? AGY_FAMILY_ID : executorId
}
export const OVERVIEW_TAB_KEY = 'overview'

/** dsh 插件清单的一行（只取用到的字段；`remote.pluginInventory.list()` 的 `entries[]`）。 */
export interface InventoryRow {
  readonly moduleName: string
  readonly enabled: boolean
  readonly fiberPhase: 'pending' | 'loading' | 'active' | 'failed' | 'unloading' | null
}

export type RuntimeTabState = 'enabled' | 'disabled' | 'failed' | 'unavailable'

export interface RuntimeTab {
  readonly key: string
  readonly kind: 'overview' | 'native' | 'executor'
  readonly label: string
  readonly state: RuntimeTabState
  /** 非启用态的说明（tab 内容与状态点的提示）。 */
  readonly reason?: string
}

const OFF_NOTE = '它的执行组合当前不可派工'
const disabledOf = (name: string): RuntimeTab['reason'] => `${name} 执行器已停用——${OFF_NOTE}`
const failedOf = (name: string): RuntimeTab['reason'] => `${name} 执行器启动失败——${OFF_NOTE}（原因见 dsh 启动日志）`
const notReadyOf = (name: string): RuntimeTab['reason'] => `${name} 执行器还没就绪——${OFF_NOTE}（原因见 dsh 启动日志）`

function stateOf(row: InventoryRow | undefined, isLoaded: boolean, name: string): { state: RuntimeTabState; reason?: string } {
  if (row !== undefined && !row.enabled) return { state: 'disabled', reason: disabledOf(name)! }
  if (row?.fiberPhase === 'failed') return { state: 'failed', reason: failedOf(name)! }
  return isLoaded ? { state: 'enabled' } : { state: 'unavailable', reason: notReadyOf(name)! }
}

/**
 * 合成 tab 列表：概览 → dsh 原生 → 已加载的执行器（注册顺序）→ 已安装未加载的（目录顺序）。
 * @param executors - 视图里已加载的执行器。
 * @param inventory - dsh 插件清单；`undefined` = 读不到（只列已加载的，全部按启用）。
 */
export function tabsOf(executors: readonly { readonly executorId: string; readonly displayName: string }[], inventory: readonly InventoryRow[] | undefined): readonly RuntimeTab[] {
  const rowOf = (executorId: string): InventoryRow | undefined => {
    const known = EXECUTOR_PLUGIN_CATALOG.find(e => e.executorId === executorId)
    return known === undefined ? undefined : inventory?.find(r => r.moduleName === known.moduleName)
  }
  // F041：dsh 原生成员执行器并进「dsh 原生」tab（与协调载体同一个 tab），不另出执行器 tab。
  // F050：agy 家族（缺省与各额外账号）并进一个 agy tab，标签取插件目录里的家族名，状态按插件清单那一行。
  const loadedTabs: RuntimeTab[] = []
  for (const e of executors) {
    if (e.executorId === NATIVE_TAB_KEY) continue
    const key = runtimeTabKeyOf(e.executorId)
    if (loadedTabs.some(t => t.key === key)) continue
    const label = key === e.executorId && key !== CODEX_FAMILY_ID
      ? e.displayName
      : (EXECUTOR_PLUGIN_CATALOG.find(k => k.executorId === key)?.displayName ?? key)
    loadedTabs.push({ key, kind: 'executor', label, ...stateOf(rowOf(key), true, label) })
  }
  const installed = EXECUTOR_PLUGIN_CATALOG
    .filter(k => k.coreBuiltin !== true && k.executorId !== NATIVE_TAB_KEY && !loadedTabs.some(t => t.key === k.executorId) && inventory?.some(r => r.moduleName === k.moduleName) === true)
    .map((k): RuntimeTab => ({ key: k.executorId, kind: 'executor', label: k.displayName, ...stateOf(rowOf(k.executorId), false, k.displayName) }))
  return [
    { key: OVERVIEW_TAB_KEY, kind: 'overview', label: '概览', state: 'enabled' },
    { key: NATIVE_TAB_KEY, kind: 'native', label: 'dsh', state: 'enabled' },
    ...loadedTabs, ...installed,
  ]
}

export interface RuntimeCounts {
  /** = 适配器表行数 = 执行器 tab 数（dsh 原生 + 已安装的执行器，含停用 / 不可用；不含概览）。 */
  readonly adapters: number
  /** = 组合表里可派工的行数 = 派工组合菜单可选数（不含不可派工与「仅协调」）。 */
  readonly dispatchableCombos: number
  /** = 各 adapter 页运行中清单的行数之和。 */
  readonly inflight: number
}

/** FR-003 的计数口径（全站唯一定义）。 */
export function runtimeCountsOf(view: { readonly executors: readonly { readonly combos: readonly { readonly availability: string }[]; readonly inflight: readonly unknown[] }[] }, tabs: readonly RuntimeTab[]): RuntimeCounts {
  return {
    adapters: tabs.filter(t => t.kind !== 'overview').length,
    dispatchableCombos: view.executors.reduce((n, e) => n + e.combos.filter(c => c.availability !== 'unavailable').length, 0),
    inflight: view.executors.reduce((n, e) => n + e.inflight.length, 0),
  }
}

/** F041 FR-008：「dsh 原生」tab 的两态。可用 = 成员执行器已加载且在线（或状态未知：组合照样可派，与组合菜单同口径）。 */
export type NativeMemberState<E> =
  | { readonly state: 'available'; readonly executor: E }
  | { readonly state: 'unavailable'; readonly reason: string; readonly executor?: E }

/** 成员执行器行没加载（停用或启动失败）时的原因。 */
export const NATIVE_MEMBER_NOT_LOADED = 'dsh 成员执行器没有加载（插件行被停用或启动失败，原因见 dsh 启动日志）'

/**
 * 「dsh 原生」tab 的成员执行器两态（Core 内置，没有「没装」一态，F041 design §6）。
 * @param executors - 运行时视图里已加载的执行器。
 */
export function nativeMemberOf<E extends { readonly executorId: string; readonly online: boolean; readonly stateUnknown?: true; readonly reason?: string }>(executors: readonly E[]): NativeMemberState<E> {
  const executor = executors.find(e => e.executorId === NATIVE_TAB_KEY)
  if (executor === undefined) return { state: 'unavailable', reason: NATIVE_MEMBER_NOT_LOADED }
  if (executor.online || executor.stateUnknown === true) return { state: 'available', executor }
  return { state: 'unavailable', reason: executor.reason ?? '原因未知', executor }
}
