/**
 * 执行器描述符与能力词表（spec FR-001 / system-design §4.1）。
 *
 * 声明是**候选**：Core 在运行时实际探测到的能力为准，不一致时以探测为准并保留两个值
 * （见 `capabilities.ts`）。
 */

import type { ApprovalTier } from './approval.ts'
import type { ExecutorId, ProtocolFamily } from './executor-events.ts'
import type { AdapterRuntimeInfo } from './runtime-info.ts'

/** 能力位（与 system-design §4.1 逐项对应，共 11 位）。 */
export type CapabilityId =
  | 'resume'
  | 'stream_events'
  | 'approvals'
  | 'approvals_active'
  | 'per_turn_model'
  | 'per_turn_effort'
  | 'structured_output'
  | 'queue_followup'
  | 'steer_followup'
  | 'stop'
  | 'rate_limits'

/** 全部能力位（顺序固定，供 UI 与测试穷尽）。 */
export const CAPABILITY_IDS = [
  'resume',
  'stream_events',
  'approvals',
  'approvals_active',
  'per_turn_model',
  'per_turn_effort',
  'structured_output',
  'queue_followup',
  'steer_followup',
  'stop',
  'rate_limits',
] as const satisfies readonly CapabilityId[]

/** 协议族全集（与 system-design §4.1 一致）。 */
export const PROTOCOL_FAMILIES = [
  'codex_app_server',
  'claude_stream_json',
  'dsh_native',
  'acp',
  'zcode_app_server',
] as const satisfies readonly ProtocolFamily[]

/** 只允许由运行时探测置位的位（声明不是依据）。 */
export const PROBE_ONLY_CAPABILITY_IDS = ['approvals_active'] as const satisfies readonly CapabilityId[]

/** 能力位到布尔的映射。 */
export type CapabilityBits = Readonly<Record<CapabilityId, boolean>>

/** 适配器注册的描述符。 */
export interface ExecutorDescriptor {
  /** 适配器 id（例如 `codex`、`claude-code`）。 */
  readonly id: ExecutorId
  /** 拥有该适配器的包名（审计用，不作协作通道）。 */
  readonly ownerPackage: string
  /** 协议族：一个协议族一个适配器。 */
  readonly protocolFamily: ProtocolFamily
  /** 声明能力位（候选，可能被探测覆盖）。 */
  readonly capabilities: CapabilityBits
  /**
   * 显示名（F050 design §1：执行器自己给的名字，Core 优先取它；缺省按 Core 内置表或 id）。agy 额外账号为「agy（<显示名>）」，
   * 改名只换它、不换 id（#8）。
   */
  readonly displayName?: string
  /**
   * 不经审批、由 CLI 自行处理的工具类（F018 IR-002；成员卡据此说明「红线不保护它们」）。缺省 = 未声明，不推断为空。
   * 例：zcode 严格档下判为低风险的只读命令。
   */
  readonly unprompted_tool_classes?: readonly string[]
  /** 各档位的已知例外原因（F018 IR-002；成员卡原样展示），没有例外的档不写。 */
  readonly tier_exceptions?: Readonly<Partial<Record<ApprovalTier, string>>>
  /**
   * 随进程启动下发、进程存活期间改不了的审批档（F018 design §5.5）：例如 Claude 严格档的 `permissions.ask` 注入为 `['strict']`。
   * 成员进程的启动档与任务当前档在「是否属于这些档」上不一致时，Core 提示「当前进程仍按旧策略」。缺省 = 档位逐轮生效，不提示。
   */
  readonly process_bound_tiers?: readonly ApprovalTier[]
  /**
   * 该执行器**不支持**的审批档（F052 FR-011）：作用域档位在其中时，组合选择置灰、派工各入口与交付前段以 Core 自有码
   * `tier_unsupported` 拒绝，执行器自己收到该档也拒绝拉起（fail closed）。与 {@link tier_exceptions}（支持，但有已知例外，只展示）、
   * {@link process_bound_tiers}（支持，随进程启动下发）语义不同。缺省 = 三档都支持。例：dsh 原生成员在 dsh 0.2.2 下不支持 `strict`
   * （严格档依赖的 `hooks-claude-code` 被上游挪进 experimental）。
   */
  readonly unsupported_tiers?: readonly ApprovalTier[]
  /**
   * 不支持的原因（执行器给出、Core 与界面原样展示，与 {@link tier_exceptions} 同一取文案方式）；键应在 {@link unsupported_tiers} 里，
   * 没写的档由 Core 用通用文案。
   */
  readonly unsupported_tier_reasons?: Readonly<Partial<Record<ApprovalTier, string>>>
}

/** 由部分能力位构造完整位图（未写的位一律 false）。 */
export function capabilityBits(partial: Partial<Record<CapabilityId, boolean>> = {}): CapabilityBits {
  return Object.fromEntries(CAPABILITY_IDS.map(id => [id, partial[id] ?? false])) as CapabilityBits
}

/**
 * 适配器的运行时探测结果（spec FR-001 / FR-009）。
 *
 * 探测只报告**它真的观测到**的位：没探测到的位不置位（`undefined`），
 * 由合并规则决定退回声明值还是落 false。
 */
export interface AdapterProbe {
  readonly executorId: ExecutorId
  /** 在线 / 离线：离线时能力位退回声明值，并保留原因。 */
  readonly state: 'online' | 'offline'
  /** 离线原因（缺二进制、未登录等），必填当 `state === 'offline'`。 */
  readonly offlineReason?: string
  /**
   * 离线时仍可信的详情（F047 T023）：字段语义同 `AdapterRuntimeInfo` 的同名字段。聚合层对离线适配器不调 `runtimeInfo`（不对离线 CLI
   * 再拉进程），而是把它原样并入离线的运行时信息——如 agy 未登录时的登录态、版本、「不提供额度」。没有可信详情时不带。
   */
  readonly offlineDetail?: Pick<AdapterRuntimeInfo, 'auth' | 'cliVersion' | 'cliPath' | 'rateLimitsUnavailable'>
  /** 探测到的能力位（仅包含真的观测过的位）。 */
  readonly capabilities: Partial<Record<CapabilityId, boolean>>
  /** 每个位的可读原因 / 证据（不一致时必须能解释是哪条本机配置造成的）。 */
  readonly reasons: Partial<Record<CapabilityId, string>>
  readonly observedAt: number
}
