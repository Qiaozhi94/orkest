/**
 * F014 T019：组合事实的目录与派生辅助（从 `combo-facts.ts` 拆出，守文件行数上限；语义不变）。
 */
import { catalogStateOf, codexAccountReason, comboLabelOf, freezeCombo, isPrivateCodexExecutor } from '@qiaozhi/orkest-contracts'
import type { AdapterRuntimeInfo, ExecutorId, ModelEfforts, OrkestAdmissionService, RuntimeLiveFacts } from '@qiaozhi/orkest-contracts'
import { OBSERVED_WINDOW_LABEL, overlayObservedQuota, tierSupportOf } from '@qiaozhi/orkest-core-domain'
import type { ComboLimit, ObservedLimit } from '@qiaozhi/orkest-core-domain'

import type { ProbeResult } from './combo-facts.ts'
import type { ComboAvailability, ComboFact, ExecutorFact } from './dispatch-types.ts'
import type { ComboOption } from './types.ts'

/** 某执行器最近一次已验证的目录。 */
export interface VerifiedCatalog {
  readonly models: readonly string[]
  readonly registration?: number
  readonly efforts?: ModelEfforts
  /** CLI 报告的当前默认模型（BUG-20261004007）；随已验证目录一起保留。 */
  readonly defaultModel?: string
  /** 模型段为 `CLI_DEFAULT_MODEL` 的组合显示的当前默认模型名（F008 FR-009）。 */
  readonly defaultModelLabel?: string
  /** BUG-20261206003：模型显示名与所属 provider 显示名；随已验证目录一起保留，目录未刷新时沿用。 */
  readonly modelLabels?: Readonly<Record<string, string>>
  readonly modelProviders?: Readonly<Record<string, string>>
  /** F040 T031（A）：该执行器新拉起会话的宿主工具通道；随已验证目录一起保留，状态未知 / 目录未刷新时沿用。 */
  readonly hostToolChannel?: 'text_block'
  /** BUG-20261023001：用户 MCP 不可用（运行时信息给了 `userMcpNote`）；同上随目录保留、沿用。 */
  readonly noUserMcp?: true
}

/** 当前认证会限制额外 Codex 账号是否可用，旧目录可以继续显示。 */
export function verdictOf(a: AdapterRuntimeInfo, catalogs: ReadonlyMap<string, VerifiedCatalog>, now: number, registrationMatches: boolean): { catalog: VerifiedCatalog; availability: ComboAvailability; reason?: string; stale: boolean } | undefined {
  const candidate = catalogs.get(a.executorId)
  const stored = isPrivateCodexExecutor(a.executorId) && a.registration !== candidate?.registration ? undefined : candidate
  const catalog = catalogStateOf(a)
  const current = catalog.state === 'verified' && a.availableModels !== undefined ? catalogOf(a, a.availableModels) : undefined
  const reason = codexAccountReason(a.executorId, registrationMatches && a.stateUnknown !== true && a.state === 'online' ? a.codexAccount : undefined, now)
  if (isPrivateCodexExecutor(a.executorId) && reason !== undefined) {
    const known = current ?? stored
    return known === undefined ? undefined : { catalog: known, availability: 'unavailable', reason: a.codexAccount?.state === 'ready' ? reason : a.reason ?? reason, stale: current === undefined }
  }
  if (a.stateUnknown === true) return stored === undefined ? undefined : { catalog: stored, availability: 'unknown', reason: a.reason ?? '状态未知', stale: true }
  if (a.state === 'offline') return stored === undefined ? undefined : { catalog: stored, availability: 'unavailable', reason: `执行器离线：${a.reason ?? '未给原因'}`, stale: true }
  if (current !== undefined) return { catalog: current, availability: 'available', stale: false }
  if (catalog.state !== 'unknown' || stored === undefined) return undefined
  return { catalog: stored, availability: 'unknown', reason: `目录未刷新：${catalog.reason ?? '目录读取失败'}`, stale: true }
}

/**
 * F040 T031 / CODE-004：新建会话的宿主工具通道。执行器在线（非状态未知）时一律取本次运行时信息——与目录读不读得出无关
 * （升级 / 降级后目录读失败，沿用旧目录里的旧通道会让每次 start 都撞 incompatible_version）；只有状态未知 / 离线才沿用上次已验证的值。
 */
export function channelFactOf(a: AdapterRuntimeInfo, catalog: VerifiedCatalog): { hostToolChannel?: 'text_block' } {
  const channel = a.state === 'online' && a.stateUnknown !== true ? a.hostToolChannel : catalog.hostToolChannel
  return channel === 'text_block' ? { hostToolChannel: 'text_block' } : {}
}

/**
 * BUG-20261023001：组合的已知能力限制（进协作元信息，做推荐的成员据此避开）。「用户 MCP 不可用」与通道同口径：在线（非状态未知）取本次
 * 运行时信息，否则沿用上次已验证的值；「运行中不能追加」取能力位（`steer_followup` 明确为 false 才算）。
 */
export function limitsFactOf(a: AdapterRuntimeInfo, catalog: VerifiedCatalog, steer: boolean | undefined): { limits?: readonly ComboLimit[] } {
  const noUserMcp = a.state === 'online' && a.stateUnknown !== true ? a.userMcpNote !== undefined : catalog.noUserMcp === true
  const limits: ComboLimit[] = [...(noUserMcp ? ['no_user_mcp' as const] : []), ...(steer === false ? ['no_steer' as const] : [])]
  return limits.length === 0 ? {} : { limits }
}

/** 单个执行器本次给出了确定结论：不是状态未知、也不是目录未知（「不报目录」与确定性离线算确定）。 */
export function adapterVerified(a: AdapterRuntimeInfo): boolean {
  return a.stateUnknown !== true && catalogStateOf(a).state !== 'unknown'
}

/** 报告了目录状态的执行器在本次探测里都已验证（「不报目录」与确定性离线不参与）。 */
export function isVerified(probe: ProbeResult): boolean {
  return probe.runtime.adapters.every(adapterVerified)
}

/**
 * 一个执行器的模型按 CLI 给出的顺序（BUG-20261004007：Codex 的目录新模型在前），CLI 报告的默认模型挪到最前；
 * 组合清单、@ 列表与协作元信息都沿用这个顺序，不再按名字排（按名字 `gpt-5.5` 会排在 `gpt-6.1-sol` 前面）。
 */
function modelsInOrder(c: { readonly models: readonly string[]; readonly defaultModel?: string }): readonly string[] {
  const d = c.defaultModel
  return d !== undefined && c.models.includes(d) ? [d, ...c.models.filter(m => m !== d)] : c.models
}

/** 运行时信息 → 已验证目录（模型、深度表、默认模型与其显示名）。 */
export function catalogOf(a: AdapterRuntimeInfo, models: readonly string[]): VerifiedCatalog {
  return {
    models,
    ...(a.registration === undefined ? {} : { registration: a.registration }),
    ...(a.modelEfforts === undefined ? {} : { efforts: a.modelEfforts }),
    ...(a.defaultModel === undefined ? {} : { defaultModel: a.defaultModel }),
    ...(a.defaultModelLabel === undefined ? {} : { defaultModelLabel: a.defaultModelLabel }),
    ...(a.modelLabels === undefined ? {} : { modelLabels: a.modelLabels }),
    ...(a.modelProviders === undefined ? {} : { modelProviders: a.modelProviders }),
    ...(a.hostToolChannel === 'text_block' ? { hostToolChannel: 'text_block' as const } : {}),
    ...(a.userMcpNote === undefined ? {} : { noUserMcp: true as const }),
  }
}

/** 目录 → 组合变体：每个模型先出「默认深度」变体（带 CLI 报告的默认深度提示），再按 CLI 顺序出各深度；剔除字面量 `default` 与空值。 */
export function variantsOf(catalog: VerifiedCatalog): { model: string; effort?: string; defaultEffort?: string }[] {
  return modelsInOrder(catalog).flatMap(model => {
    const offered = catalog.efforts?.[model]
    const efforts = [...new Set((offered?.efforts ?? []).filter(e => e.length > 0 && e !== 'default'))]
    return [{ model, ...(offered?.defaultEffort === undefined ? {} : { defaultEffort: offered.defaultEffort }) }, ...efforts.map(effort => ({ model, effort }))]
  })
}

/** F014（VS-59）：组合事实里的观测窗口 → 选项字段。 */
function observedOptionOf(c: ComboFact): { observedResetsAt?: number } {
  const at = c.windows?.find(w => w.label === OBSERVED_WINDOW_LABEL)?.resetsAt
  return at === undefined ? {} : { observedResetsAt: at }
}

/** 执行器级事实（三态 + 是否沿用已验证目录）。 @param probe - 探测结论。 @param catalogs - 各执行器最近一次已验证目录。 */
export function executorsOf(probe: ProbeResult, catalogs: ReadonlyMap<string, VerifiedCatalog>): ExecutorFact[] {
  return probe.runtime.adapters.map((a): ExecutorFact => {
    const stored = catalogs.get(a.executorId)
    const known = (catalog: VerifiedCatalog | undefined): { effortsKnown?: readonly string[] } => {
      const models = catalog?.models.filter(m => catalog.efforts?.[m] !== undefined) ?? []
      return models.length === 0 ? {} : { effortsKnown: models }
    }
    const stale = stored === undefined ? {} : { catalogStale: true as const, ...known(stored) }
    if (a.stateUnknown === true) return { executorId: a.executorId, state: 'unknown', catalog: 'unknown', ...stale, ...(a.reason === undefined ? {} : { reason: a.reason }) }
    if (a.state === 'offline') return { executorId: a.executorId, state: 'offline', catalog: 'unreported', reason: a.reason ?? `${a.executorId} 离线（未给原因）` }
    const catalog = catalogStateOf(a)
    if (catalog.state === 'verified') return { executorId: a.executorId, state: 'online', catalog: 'verified', ...known({ models: a.availableModels ?? [], ...(a.modelEfforts === undefined ? {} : { efforts: a.modelEfforts }) }) }
    if (catalog.state === 'unreported') return { executorId: a.executorId, state: 'online', catalog: 'unreported' }
    return { executorId: a.executorId, state: 'online', catalog: 'unknown', ...stale, ...(catalog.reason === undefined ? {} : { reason: catalog.reason }) }
  })
}

/** 组合事实 → 选项（@ 清单与新建弹窗）。 */
export function optionOf(c: ComboFact): ComboOption {
  return {
    comboRef: c.comboRef, comboLabel: c.label, executorId: c.executorId ?? '', model: c.model ?? '', ...observedOptionOf(c),
    ...(c.effort === undefined ? {} : { effort: c.effort }), ...(c.defaultEffort === undefined ? {} : { defaultEffort: c.defaultEffort }),
    ...(c.catalogStale === true ? { catalogStale: true } : {}), ...(c.cliDefault === true ? { cliDefault: true } : {}),
    ...(c.modelLabel === undefined ? {} : { modelLabel: c.modelLabel }), ...(c.providerLabel === undefined ? {} : { providerLabel: c.providerLabel }),
    ...(c.effortsRefreshable === true ? { effortsRefreshable: true } : {}),
    ...(c.availability === undefined ? {} : { availability: c.availability }), ...(c.reason === undefined ? {} : { reason: c.reason }),
    ...(c.unsupportedTiers === undefined ? {} : { unsupportedTiers: c.unsupportedTiers }), // F052 FR-011
    ...(c.unsupportedTierReasons === undefined ? {} : { unsupportedTierReasons: c.unsupportedTierReasons }),
  }
}

/** BUG-20261206003：模型显示名与所属 provider 显示名（取自已验证目录；缺键不给，界面退回模型 id）。 */
export function labelsFactOf(catalog: VerifiedCatalog, model: string): { modelLabel?: string; providerLabel?: string } {
  const label = catalog.modelLabels?.[model]
  const provider = catalog.modelProviders?.[model]
  return { ...(label === undefined || label.length === 0 ? {} : { modelLabel: label }), ...(provider === undefined || provider.length === 0 ? {} : { providerLabel: provider }) }
}

/** 某次探测结论对应的三态组合事实（含观测窗口叠加，与派工路径同一出口）。 */
export function buildComboFacts(input: {
  readonly probe: ProbeResult
  readonly catalogs: ReadonlyMap<string, VerifiedCatalog>
  readonly limits: readonly ObservedLimit[]
  readonly live: ReadonlyMap<ExecutorId, RuntimeLiveFacts> | undefined
  readonly now: number
  readonly displayNames: ReadonlyMap<string, string>
  readonly displayNameOf: (executorId: string) => string
  readonly admission?: OrkestAdmissionService
}): ComboFact[] {
  const { probe, catalogs, limits, live, now, displayNames, displayNameOf, admission } = input
  return probe.runtime.adapters.flatMap(a => {
    const listing = probe.listings.find(l => l.descriptor.id === a.executorId)
    if (listing === undefined && probe.listings.length > 0) return []
    const adm = admission?.checkSync(a.executorId)
    if (adm !== undefined && !adm.allowed && adm.code === 'family_removed') return []
    const current = live?.get(a.executorId)
    const valid = !isPrivateCodexExecutor(a.executorId) || live === undefined || (current?.registration !== undefined && current.registration === a.registration && current.codexAuthRevision === a.codexAuthRevision)
    const verdict = verdictOf(a, catalogs, now, valid)
    if (verdict === undefined) return []
    const blockedByAdm = adm !== undefined && !adm.allowed
    return variantsOf(verdict.catalog).map(({ model, effort, defaultEffort }): ComboFact => {
      const names = { adapter: displayNames.get(a.executorId) ?? displayNameOf(a.executorId), ...(verdict.catalog.defaultModelLabel === undefined ? {} : { cliDefaultModel: verdict.catalog.defaultModelLabel }) }
      const snapshot = freezeCombo({ executorId: a.executorId, model, ...(effort === undefined ? {} : { effort }) }, names)
      const effectiveAvailability = blockedByAdm ? 'unavailable' : verdict.availability
      const effectiveReason = blockedByAdm ? adm.reason : verdict.reason
      return {
        comboRef: snapshot.comboRef, label: comboLabelOf(snapshot, names), available: effectiveAvailability === 'available', availability: effectiveAvailability,
        ...(effectiveReason === undefined ? {} : { reason: effectiveReason }), ...(verdict.stale ? { catalogStale: true } : {}),
        executorId: a.executorId, model, ...(effort === undefined ? {} : { effort }), ...(defaultEffort === undefined ? {} : { defaultEffort }),
        ...overlayObservedQuota({ executorId: a.executorId, comboRef: snapshot.comboRef, rateLimits: listing?.capabilities.bits.rate_limits === true, ...(a.rateLimits === undefined ? {} : { windows: a.rateLimits }) }, a.rateLimitsObservedAt ?? a.observedAt, limits),
        sealed: listing?.sealed === true, ...(model === verdict.catalog.defaultModel ? { cliDefault: true } : {}),
        ...labelsFactOf(verdict.catalog, model),
        ...(a.modelEffortsRefreshable === true ? { effortsRefreshable: true } : {}),
        ...channelFactOf(a, verdict.catalog), ...limitsFactOf(a, verdict.catalog, listing?.capabilities.bits.steer_followup),
        ...tierSupportOf(listing?.descriptor),
      }
    })
  })
}
