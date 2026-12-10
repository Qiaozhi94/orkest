/**
 * F009 T007 — 插件能力 availability 判定（spec FR-010 / FR-006；design §4 判定表；system-design §5.3）。
 *
 * 输入是两路事实：宿主事实（loader 条目，由 core-service 读 `ctx.loader.entries()` 后转成 {@link HostEntryFact}）与
 * 插件登记（{@link PluginRegistrationFact}）。第一条命中即返回；**只有第 12 行给出 `available`，兜底是 `blocked`**
 * ——把最宽松的状态当默认值会把 dispose 后的插件判成可用（Round 2 DOC-024）。纯函数，不做 IO。
 */
import { PLUGIN_CAPABILITY_CONTRACT_VERSION } from '@qiaozhi/orkest-contracts'
import type {
  KnownPluginCapability, PluginCapabilityAvailability, PluginCapabilityDescriptor, PluginCapabilityReason, PluginCapabilityState,
} from '@qiaozhi/orkest-contracts'

/** loader 条目 fiber 的阶段；`unknown` = 上游出现了本表未映射的状态。`undefined` = 条目没有 fiber。 */
export type HostFiberState = 'pending' | 'loading' | 'active' | 'failed' | 'disposed' | 'unloading' | 'unknown'

export interface HostEntryFact {
  /** 条目的 `options.name`（模块说明符）。 */
  readonly name: string
  /** 条目停用（含祖先分组停用）。 */
  readonly disabled: boolean
  /** 条目的 init 任务在途（模块正在 import）。 */
  readonly initInFlight: boolean
  /** 上游正在 dispose 该条目的 fiber（cordis 4.0.2 的 `entry._disposing > 0`：update 重启时旧 fiber 已摘下、新 fiber 未建）。F009-CODE-022。
   * cordis 4.0.5（F035）起改为同一 fiber 原地重启，空档表现为 `fiberState: unloading`，本字段恒为假、保留兼容。 */
  readonly disposing?: boolean
  readonly fiberState?: HostFiberState
  /** `fiber.inject` 中取不到的服务名（只在 PENDING 时有意义）。 */
  readonly missingInject: readonly string[]
}

export interface PluginRegistrationFact {
  readonly descriptor: PluginCapabilityDescriptor
  /** 贡献名 → 失败原因（插件经登记句柄上报，或 Core 数据贡献服务代记）。 */
  readonly failures: ReadonlyMap<string, string>
}

/** 页面内规则的输入（design §4）：`task.view` 里有没有该 viewKey、本页有没有捕获到该视图的渲染错误。 */
export interface PageFacts {
  readonly viewRegistered: boolean
  readonly renderError?: string
}

function result(cap: KnownPluginCapability, now: string, state: PluginCapabilityState, reason?: PluginCapabilityReason, detail?: string): PluginCapabilityAvailability {
  return { capability_id: cap.id, state, ...(reason === undefined ? {} : { reason_code: reason }), ...(detail === undefined ? {} : { detail }), observed_at: now }
}

function failedContributions(reg: PluginRegistrationFact, required: boolean): string | undefined {
  const names = reg.descriptor.contributions.filter(c => c.required === required && reg.failures.has(c.name)).map(c => `${c.name}（${reg.failures.get(c.name) ?? ''}）`)
  return names.length === 0 ? undefined : names.join('、')
}

/** design §4 判定表（13 行，第一条命中即返回）。 */
export function pluginCapabilityAvailabilityOf(
  cap: KnownPluginCapability, entries: readonly HostEntryFact[], registration: PluginRegistrationFact | undefined, now: string,
): PluginCapabilityAvailability {
  const matched = entries.filter(e => e.name === cap.package)
  const e = matched[0]
  if (e === undefined) return result(cap, now, 'absent', 'not_installed')
  if (matched.length > 1) return result(cap, now, 'blocked', 'duplicate_entry')
  if (e.disabled) return result(cap, now, 'blocked', 'disabled')
  if (e.fiberState === undefined) return e.initInFlight || e.disposing === true ? result(cap, now, 'blocked', 'transitioning') : result(cap, now, 'failed', 'load_failed')
  switch (e.fiberState) {
    case 'failed': return result(cap, now, 'failed', 'load_failed')
    case 'pending': return result(cap, now, 'blocked', 'waiting_dependency', e.missingInject.length === 0 ? undefined : e.missingInject.join(', '))
    case 'loading': case 'unloading': case 'disposed': return result(cap, now, 'blocked', 'transitioning')
    case 'active': {
      if (registration === undefined) return result(cap, now, 'blocked', 'not_registered')
      const version = registration.descriptor.contract_version
      if (version !== PLUGIN_CAPABILITY_CONTRACT_VERSION) return result(cap, now, 'incompatible', 'contract_mismatch', `需要契约 v${PLUGIN_CAPABILITY_CONTRACT_VERSION}，插件为 v${version}`)
      const required = failedContributions(registration, true)
      if (required !== undefined) return result(cap, now, 'blocked', 'required_contribution_failed', required)
      const optional = failedContributions(registration, false)
      return optional === undefined ? result(cap, now, 'available') : result(cap, now, 'degraded', 'optional_contribution_failed', optional)
    }
    default: return result(cap, now, 'blocked', 'transitioning')
  }
}

/**
 * 页面内两条规则（spec FR-006）：渲染崩溃 → `failed(render_failed)`（优先）；`available` / `degraded` 但 slot 里没有该 viewKey
 * → `blocked(view_missing)`。其余状态不改写。
 */
export function applyPageRules(a: PluginCapabilityAvailability, page: PageFacts): PluginCapabilityAvailability {
  const viewable = a.state === 'available' || a.state === 'degraded'
  if (!viewable) return a
  if (page.renderError !== undefined) return { capability_id: a.capability_id, state: 'failed', reason_code: 'render_failed', detail: page.renderError, observed_at: a.observed_at }
  if (!page.viewRegistered) return { capability_id: a.capability_id, state: 'blocked', reason_code: 'view_missing', observed_at: a.observed_at }
  return a
}
