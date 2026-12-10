/**
 * 本机运行时信息（spec FR-009 / US-005 / system-design §4.2）。
 *
 * 口径差异必须如实呈现，不猜：codex 有 `account/rateLimits/read`；claude 没有对等方法，
 * 拿不到就标 `unknown` 并写明口径（design §9「额度口径（claude）」）。
 */

import type { ExecutorId } from './executor-events.ts'

/** 认证方式与状态。 */
export interface AuthState {
  readonly mode: 'cli_login' | 'api_key'
  readonly state: 'signed_in' | 'signed_out' | 'unknown'
}

/** 一个额度窗口（例如 codex 的 5h / 周）。 */
export interface RateLimitWindow {
  readonly label: string
  /** 已用百分比（0–100）；CLI 没给就省略。 */
  readonly usedPercent?: number
  /** 窗口重置时刻（epoch ms）。 */
  readonly resetsAt?: number
}

/** 单个 adapter 的运行时状态。 */
export interface AdapterRuntimeInfo {
  /** F054: managed ChatGPT authorization evidence is independent of the model catalog and quota. */
  readonly codexAccount?: CodexAccountReadiness
  readonly codexAuthRevision?: number
  /** Executor registration that produced this observation. */
  readonly registration?: number
  readonly executorId: ExecutorId
  readonly runtimeId: string
  readonly state: 'online' | 'offline'
  /** 缺二进制 / 未登录等离线原因（`state === 'offline'` 时必填）。 */
  readonly reason?: string
  readonly cliPath?: string
  readonly cliVersion?: string
  /**
   * 版本低于已验证范围时的显式告警（NFR-005：不得静默按旧协议跑）。
   * 实现期补入（2026-09-19）：T006 的探测结论需要它，而运行时信息是它唯一的落点。
   */
  readonly versionWarning?: string
  readonly auth?: AuthState
  readonly rateLimits?: readonly RateLimitWindow[]
  /** 额度口径说明（例如「claude 无对等方法，标 unknown 不猜」）。 */
  readonly rateLimitsNote?: string
  /**
   * F047 FR-008（optional 追加）：执行器明确不提供额度时，额度行原样写的一句话（如「agy 不提供额度」）；只在 `rateLimits` 缺省时用。
   * 与 {@link rateLimitsNote}（读不出时的口径说明，额度行写「—」）不同：这是确定的「没有」，不是「读不出」。
   */
  readonly rateLimitsUnavailable?: string
  /** F047 FR-008（optional 追加）：CLI 只读报告的订阅等级显示名（如 agy `session/new._meta.antigravity.tier.name` = Google AI Pro）；读不到即缺省。 */
  readonly subscriptionTier?: string
  readonly availableModels?: readonly string[]
  /**
   * 按模型的可选思考深度（BUG-20260929003）：CLI 原值、CLI 给的顺序；键 ∈ `availableModels`。
   * 缺键 = CLI 没报告或该模型不支持，**不猜**；`defaultEffort` 只作提示，不进组合标识。
   */
  readonly modelEfforts?: ModelEfforts
  /**
   * 该执行器的深度目录可按需重新读取（F040 FR-006：`ExecutorService.refreshModelEfforts`）；只有维护深度目录的执行器（OpenCode）给 `true`。
   * 界面据此在深度子菜单末尾放「不准？」，不按执行器名判断。
   */
  readonly modelEffortsRefreshable?: boolean
  /**
   * F040 FR-011：新拉起的成员会话经文本交接块提交宿主工具（OpenCode 2.x 在线时给出）；缺省 = 工具通道。
   * Core 据此在协作元信息里换提示行（交付时取，见 `HostToolsRequested.channel`）。
   */
  readonly hostToolChannel?: 'text_block'
  /** F040 FR-011 / AC-016：用户自己配的 MCP 在该执行器成员里不可用时的说明（OpenCode 2.x：Code Mode 关闭）；界面在组合菜单该组下写一行，不阻塞派工。 */
  readonly userMcpNote?: string
  /**
   * F041（optional 追加）：执行器级的说明（如 dsh 原生「跳过 provider X：密钥写在配置里，Orkest 不复制」）；运行时面在该执行器页逐条写出，
   * 不阻塞派工、不影响组合。与 {@link userMcpNote}（用户 MCP 不可用）是两回事，不得混用。
   */
  readonly executorNotes?: readonly string[]
  /**
   * 模型目录状态（F033 FR-016 / D-023，optional 追加）：`verified` = 本次已读到目录（可据以判「确实没有该模型」）；
   * `unknown` = 目录请求失败 / 超时 / 解析不出，带原因——**不得**据此拒绝已选组合。
   * 缺省时按 {@link catalogStateOf} 兼容推断；「不报目录」与「目录未知」是两回事。
   */
  readonly catalog?: CatalogState
  /**
   * 本次没拿到确定性结论（F033 FR-016，optional 追加）：探测超时或抛出非确定性异常，且此前没有在线结论。
   * 为 `true` 时 `state` 记 `offline`、`reason` 以「状态未知：」开头写明原因，但**不是**确定性离线——
   * 不得据此拒绝确认或建议（确定性离线只来自探测给出的 `offline`：缺二进制、未登录等）。
   * 此前有在线结论时不置此位，而是 `state = 'online'` + `catalog.state = 'unknown'`。
   */
  readonly stateUnknown?: true
  /**
   * CLI 报告的当前默认模型（BUG-20261004007）：∈ `availableModels`；CLI 没报告就缺省，**不猜**（不按名字推「最新」）。
   * 组合清单据它把默认模型排在最前、标「CLI 默认模型」。
   */
  readonly defaultModel?: string
  /**
   * 模型由 CLI 自己的当前默认决定时（组合模型段为 `CLI_DEFAULT_MODEL`，F008 FR-009 / 开发期决策 D1），该默认模型的显示名
   * （如 zcode `workspace/readState` 模型目录里的 `GLM-5.2`）。只进组合展示名、不进组合标识、不落盘；读不到就缺省，不猜。
   */
  readonly defaultModelLabel?: string
  /**
   * BUG-20261206003：模型的显示名（给人看，不进组合标识、不落盘）：键 ∈ `availableModels`，如 Claude `opus[1m]` → `Opus 5.5`、
   * dsh 成员 `opencode-go/deepseek-v4.1-flash` → `DeepSeek V4.1 Flash`；上下文是 1M 的不写，不是 1M 且读得到时写在后面（`· 256K`）。
   * 读不到的模型缺键，界面退回模型 id。
   */
  readonly modelLabels?: Readonly<Record<string, string>>
  /** BUG-20261206003：模型所属 provider 的显示名（dsh 成员按 provider 分组，如 `OpenCode Go`）；键 ∈ `availableModels`，其它执行器缺省。 */
  readonly modelProviders?: Readonly<Record<string, string>>
  /**
   * F014（design §5）：额度窗口**实际读到**的时刻（epoch ms）。带缓存的适配器必须报（Claude 报缓存那次读取的时刻）；缺省 = 与
   * `observedAt` 相同（不带缓存的适配器）。观测窗口是否叠加以它与失败时刻比较。
   */
  readonly rateLimitsObservedAt?: number
  /** F014 FR-015：该执行器在本实例里的成员进程（执行器共享层汇总）；缺省 = 未上报。 */
  readonly memberProcesses?: readonly MemberProcessInfo[]
  /** F014 FR-011：本次宿主运行期间观测到的工具；缺省 = 尚未观测。 */
  readonly observedTools?: ObservedTools
  /** F014 FR-012：生效的审批注入与本机放行项（OpenCode）；只读事实，口令等敏感值按 #15 脱敏。 */
  readonly approvalSurface?: ApprovalSurface
  /** F014 FR-012：CLI 自己的本机用量（zcode `usage/stats`）；与 Orkest 成员用量不相加、各注口径（F008 FR-010）。 */
  readonly localUsage?: LocalUsage
  /** F014 FR-012：插件当前生效的配置（只读呈现；编辑在 设置 › 执行器 或插件面板的详情页，F013）。缺省 = 插件没报。 */
  readonly effectiveConfig?: readonly EffectiveConfigItem[]
  /** F014 FR-014：空闲多少分钟后回收成员进程（0 = 关闭）。 */
  readonly idleRecycleMinutes?: number
  readonly observedAt: number
}

export interface CodexAccountReadiness {
  readonly state: 'ready' | 'unavailable' | 'unknown'
  readonly reason?: string
  readonly observedAt: number
}

/** 生效配置的一项（F014 FR-012）。 */
export interface EffectiveConfigItem {
  readonly label: string
  readonly value: string
}

/** 成员进程（F014 FR-015）：`rssBytes` 缺省 = 读不出（不是 0）；`recyclable` = 生效 `resume` 为 true 且适配器提供回收动词。 */
export interface MemberProcessInfo {
  readonly sessionId: string
  readonly state: 'running' | 'idle' | 'recycling' | 'recycled'
  readonly idleSince?: number
  readonly rssBytes?: number
  readonly recyclable: boolean
}

/** 观测到的工具（F014 FR-011）：`full` = CLI 在会话启动时报告的完整清单（Claude init 帧）；`called` = 只从工具调用里累积，不是完整清单。 */
export interface ObservedTools {
  readonly completeness: 'full' | 'called'
  readonly builtin: readonly string[]
  readonly mcp: readonly string[]
  readonly observedAt: number
  readonly sessionId?: string
}

/** 生效的审批注入摘要（F014 FR-012）。`locallyAllowed` = 本机放行、Orkest 未注入的权限项（OpenCode 1.x），缺省 = 不计算。 */
export interface ApprovalSurface {
  readonly injected: readonly string[]
  readonly locallyAllowed?: readonly string[]
  readonly note?: string
}

/** CLI 自己的本机用量（F014 FR-012）。 */
export interface LocalUsage {
  readonly label: string
  readonly window: string
  readonly totalTokens?: number
  readonly turns?: number
  readonly sessions?: number
}

/** 适配器报告的模型目录状态（见 {@link AdapterRuntimeInfo.catalog}）。 */
export interface CatalogState {
  readonly state: 'verified' | 'unknown'
  /** 目录未知的原因（`unknown` 时应给出）。 */
  readonly reason?: string
}

/** 读出的目录状态：在 {@link CatalogState} 之外多一种「不报目录」（从不上报目录状态也不报模型清单）。 */
export type ResolvedCatalogState = CatalogState | { readonly state: 'unreported' }

/**
 * 目录状态的统一读法（F033 FR-016）：显式 `catalog` 优先；缺省时有 `availableModels` → `verified`，
 * 两者都没有 → `unreported`（该执行器不产生组合、不参与「结论是否新鲜」的判断）。离线执行器不谈目录。
 * @param info - 单个适配器的运行时信息。
 */
export function catalogStateOf(info: AdapterRuntimeInfo): ResolvedCatalogState {
  if (info.state === 'offline') return { state: 'unreported' }
  if (info.catalog !== undefined) return info.catalog.reason === undefined ? { state: info.catalog.state } : { state: info.catalog.state, reason: info.catalog.reason }
  return info.availableModels !== undefined ? { state: 'verified' } : { state: 'unreported' }
}

/**
 * 该模型的深度表是否已读到（F033 FR-016）：`modelEfforts[model]` 存在才算；缺键按未知，不据以拒绝。
 * @param info - 单个适配器的运行时信息。
 * @param model - 模型 id。
 */
export function effortsKnownFor(info: AdapterRuntimeInfo, model: string): boolean {
  return info.modelEfforts !== undefined && Object.hasOwn(info.modelEfforts, model)
}

/** 每个模型可选的思考深度（见 {@link AdapterRuntimeInfo.modelEfforts}）。 */
export type ModelEfforts = Readonly<Record<string, { readonly efforts: readonly string[]; readonly defaultEffort?: string }>>

/**
 * 一次「重新读取深度」的结论（F040 IR-001）：读取中再调用不另起读取，等待并返回进行中那次的结果；
 * `failed` 时原缓存保留，`reason` 给用户看。
 */
export interface ModelEffortsRefresh {
  readonly status: 'done' | 'failed'
  readonly read: number
  readonly failed: number
  readonly reason?: string
}

/** 本机（v0.1 唯一 runtime）的运行时信息。 */
export interface RuntimeInfo {
  readonly runtimeId: string
  readonly hostname: string
  readonly kind: 'local' | 'remote'
  readonly state: 'online' | 'offline'
  readonly observedAt: number
  readonly adapters: readonly AdapterRuntimeInfo[]
}
