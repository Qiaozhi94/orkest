/**
 * F009 T005 — 插件能力（capability provider）的目录、登记与可用性契约（spec IR-002 / IR-005 / FR-010；design §4）。
 *
 * 命名一律带 `PluginCapability` 前缀：本包里的 `CapabilityId` / `CAPABILITY_IDS` 是**执行器能力位**（`descriptor.ts`），
 * 与本文件无关。system-design §5.1 / §5.3 的 `CapabilityDescriptor` / `CapabilityAvailability` 在代码中即
 * `PluginCapabilityDescriptor` / `PluginCapabilityAvailability`。
 *
 * 插件调用 `ctx.orkestCapabilities.register` 所需的全部类型都从这里取（纯类型 import），不得依赖 core-service
 * 的 `Rejection` 联合（静默失效清单 #5）。词表只追加、不改名。
 */

/** Core 与插件之间的登记契约版本；插件登记时带上，不一致判 `incompatible`。 */
export const PLUGIN_CAPABILITY_CONTRACT_VERSION = 1

/** 目录项：Core 知道「应当有哪些插件视图」，未安装时才能给出安装指引。不是贡献点。 */
export interface KnownPluginCapability {
  readonly id: string
  /** 期望的包名：在 loader 条目里按 `options.name` 精确匹配。 */
  readonly package: string
  /** `task.view` keyed slot 的 key。 */
  readonly viewKey: string
  /** 任务头四视图里的 tab 名。 */
  readonly tab: string
  /** absent 态的原因文案。 */
  readonly installHint: string
}

export const KNOWN_PLUGIN_CAPABILITIES: readonly KnownPluginCapability[] = [
  { id: 'evidence', package: '@qiaozhi/orkest-evidence', viewKey: 'acceptance', tab: '验收', installHint: '验收视图由 Evidence 提供，当前未安装' },
  { id: 'artifact', package: '@qiaozhi/orkest-artifact', viewKey: 'resources', tab: '资源', installHint: '资源视图由 Artifact 提供，当前未安装' },
]

/** 贡献的种类：`task.view` 是客户端 UI slot，其余是 Core 渲染的数据契约（architecture §6.1）。 */
export const PLUGIN_CONTRIBUTION_KINDS = ['task.view', 'task.facet', 'task.action', 'dispatch.policy', 'output.kind'] as const
export type PluginContributionKind = (typeof PLUGIN_CONTRIBUTION_KINDS)[number]

export interface PluginContributionDecl {
  readonly name: string
  readonly kind: PluginContributionKind
  /** 必需贡献失败 → `blocked`；可选贡献失败 → `degraded`。 */
  readonly required: boolean
}

/** system-design §5.1 的 `CapabilityDescriptor`。 */
export interface PluginCapabilityDescriptor {
  readonly id: string
  readonly version: string
  /** 必须与调用方插件所属 loader 条目的包名一致，否则拒绝登记（Core 从注册上下文判定，不信任自报）。 */
  readonly owner_package: string
  readonly contract_version: number
  readonly requires?: readonly string[]
  readonly optional?: readonly string[]
  readonly contributions: readonly PluginContributionDecl[]
}

export type PluginContributionResult = { readonly ok: true } | { readonly ok: false; readonly reason: string }

/** 登记句柄：只有登记者持有；插件经它上报自己某项贡献的注册结果。 */
export interface PluginCapabilityRegistration {
  readonly ok: true
  readonly capabilityId: string
  reportContribution(name: string, result: PluginContributionResult): void
}

/**
 * `register` 的拒绝形状（与 core-service 的 `Rejection` 无关）。`owner_mismatch`：登记者不是调用方条目，或 id 属于已知能力目录里
 * 的另一个 package；`already_registered`：该 id 已被另一个 owner 登记（先到先得，不覆盖）。
 */
export interface PluginCapabilityRejection {
  readonly ok: false
  readonly code: 'owner_mismatch' | 'already_registered'
  readonly message: string
}

/** availability 六态（system-design §5.3）。 */
export const PLUGIN_CAPABILITY_STATES = ['absent', 'available', 'degraded', 'blocked', 'failed', 'incompatible'] as const
export type PluginCapabilityState = (typeof PLUGIN_CAPABILITY_STATES)[number]

/** 原因码闭集合（design §4 判定表 + 两条页面内规则）。 */
export const PLUGIN_CAPABILITY_REASONS = [
  'not_installed', 'duplicate_entry', 'disabled', 'transitioning', 'load_failed', 'waiting_dependency', 'not_registered',
  'contract_mismatch', 'required_contribution_failed', 'optional_contribution_failed', 'view_missing', 'render_failed',
] as const
export type PluginCapabilityReason = (typeof PLUGIN_CAPABILITY_REASONS)[number]

/** system-design §5.3 的 `CapabilityAvailability`（运行时，不落盘）。 */
export interface PluginCapabilityAvailability {
  readonly capability_id: string
  readonly state: PluginCapabilityState
  readonly reason_code?: PluginCapabilityReason
  /** 只放可核对的事实：缺失依赖名、期望 / 实际契约版本、失败的贡献名。 */
  readonly detail?: string
  readonly observed_at: string
}
