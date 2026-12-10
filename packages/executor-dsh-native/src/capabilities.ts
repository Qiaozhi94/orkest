/**
 * dsh 原生成员执行器的身份与能力位（F041 design §4「API / CLI / Adapter Contract」、DQ-004 / DQ-005）。
 *
 * 置灰文案一律「dsh 原生不支持<能力>：<原因>」。`approvals_active` 只由探测置位（不声明）。
 */

import { DSH_NATIVE_EXECUTOR_ID, capabilityBits } from '@qiaozhi/orkest-contracts'
import type { ApprovalTier, CapabilityBits, CapabilityId, ExecutorDescriptor } from '@qiaozhi/orkest-contracts'

export { DSH_NATIVE_EXECUTOR_ID }
export const DSH_NATIVE_OWNER_PACKAGE = '@qiaozhi/orkest-executor-dsh-native'
export const DSH_NATIVE_DISPLAY_NAME = 'dsh'

/** 持久授权选项置灰文案（dsh 的审批结果词表没有持久授权：`allowed-once | rejected | cancelled | unavailable`）。 */
export const PERSISTENT_APPROVAL_UNAVAILABLE = 'dsh 不支持总是允许：dsh 的审批词表没有持久授权，Orkest 需要记录每一次批准'

/**
 * 声明值（design §4）：`resume`（ACP `session/resume`）、`stop`（`session/cancel`）、逐轮模型 / 深度（`session/set_config_option`，
 * 下一轮生效）；`steer_followup` / `queue_followup` = false（DQ-005：运行中第二个 prompt 被拒）；`rate_limits` = false（按量计费）。
 */
export const DECLARED: CapabilityBits = capabilityBits({
  resume: true,
  stream_events: true,
  stop: true,
  approvals: true,
  per_turn_model: true,
  per_turn_effort: true,
})

export const STATIC_REASONS: Partial<Record<CapabilityId, string>> = Object.freeze({
  resume: '`session/resume` 在新进程里续接私有 profile 里的同一会话（不回放历史；数据根补丁不同即不可续接，R2-8）',
  stream_events: '`session/update` 逐条映射为统一事件（文本 / 工具 / 上下文占用），未知种类走 raw',
  structured_output: 'dsh 不支持结构化输出：成员以 ACP 文本流交付',
  steer_followup: 'dsh 不支持运行中追加：dsh ACP 一轮进行中拒收第二个 prompt（a prompt is already in flight for this session），请等本轮结束再派',
  queue_followup: 'dsh 不支持排队：dsh ACP 只有阻塞式 `session/prompt`，一轮进行中拒收第二个 prompt',
  stop: '`session/cancel` 通知 → 在途 `session/prompt` 以 `stopReason: cancelled` 返回，被中止的工具 `failed`（R2-8）',
  approvals: '`session/request_permission` 反向请求（选项只有允许一次 / 拒绝）；档位在拉起时决定（标准档 ask、自动档 never；严格档不支持：严格档依赖的 hook 插件已被 dsh 挪进 experimental）',
  rate_limits: 'dsh 不支持额度查询：按量计费的 provider 没有额度窗口，撞限流按 rate_limited 处理',
  per_turn_model: '每轮之前经 `session/set_config_option`（configId = model，值为 `["<provider>","<model>"]`）切换，下一轮生效',
  per_turn_effort: '每轮之前经 `session/set_config_option`（category = thought_level，configId = reasoning_effort）切换；可选值随模型而变，不在清单里即拒绝',
})

/**
 * F052 FR-011（Q-002）：dsh 0.2.2 把严格档依赖的 `hooks-claude-code` 挪进 `packages/experimental/`（b48384223a），正式产品不得依赖
 * experimental——严格档不支持：Core 置灰并以 `tier_unsupported` 拒绝，拉起入口收到也拒绝（fail closed）。上游给出非 experimental 的
 * 等价能力后另立 Feature 恢复。
 */
export const UNSUPPORTED_TIERS: readonly ApprovalTier[] = Object.freeze(['strict'])
/** 严格档不支持的原因（随描述交给 Core 与界面原样展示）。 */
export const STRICT_UNSUPPORTED_REASON = '严格档依赖的 hook 插件已被 dsh 挪进 experimental'

/** 支持的两档都在拉起时决定（`ask` / `never`），绑定进程（#27，design §4「换档语义」）。 */
export const PROCESS_BOUND_TIERS: readonly ApprovalTier[] = Object.freeze(['standard', 'auto'])

/** 不经审批、由 dsh 自行放行的工具（F018 IR-002；R2-5 / R2-6：进程内读取类工具不受沙箱约束、hook 不匹配它们）。 */
export const UNPROMPTED_TOOL_CLASSES: readonly string[] = Object.freeze(['read', 'grep', 'glob', 'web_search'])

const READS_UNPROMPTED = 'dsh 的读取类工具（read / grep / glob）不经审批、不受沙箱约束，可读本机任意文件（含同一 profile 下其它 dsh 成员的私有会话）；web_search 不来问'

/** 各档已知例外（design §4 例外表，F041-DOC-007；成员卡原样展示）。严格档不支持（F052），不写例外。 */
export const TIER_EXCEPTIONS: Readonly<Partial<Record<ApprovalTier, string>>> = Object.freeze({
  standard: `${READS_UNPROMPTED}；进程内 write 可不经审批写平台临时目录（/tmp 下）；工作区内的 bash 不受红线保护`,
  auto: `${READS_UNPROMPTED}；进程内 write 可不经审批写平台临时目录（/tmp 下）；工作区内的 bash 不受红线保护；带升级的请求不问、直接拒`,
})

/** 描述符（协议族 `dsh_native`，线上协议是 ACP：经 executor-acp 驱动）。 */
export const DSH_NATIVE_DESCRIPTOR: ExecutorDescriptor = Object.freeze({
  id: DSH_NATIVE_EXECUTOR_ID,
  ownerPackage: DSH_NATIVE_OWNER_PACKAGE,
  protocolFamily: 'dsh_native',
  capabilities: DECLARED,
  unprompted_tool_classes: UNPROMPTED_TOOL_CLASSES,
  tier_exceptions: TIER_EXCEPTIONS,
  process_bound_tiers: PROCESS_BOUND_TIERS,
  unsupported_tiers: UNSUPPORTED_TIERS,
  unsupported_tier_reasons: Object.freeze({ strict: STRICT_UNSUPPORTED_REASON }),
})
