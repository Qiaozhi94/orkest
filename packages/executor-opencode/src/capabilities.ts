/**
 * 能力位声明与原因（F007 FR-003 / UX-001）。置灰文案一律「OpenCode 不支持<能力>：<原因>」。
 */

import { capabilityBits } from '@qiaozhi/orkest-contracts'
import type { ApprovalTier, CapabilityBits, CapabilityId } from '@qiaozhi/orkest-contracts'

export const OPENCODE_EXECUTOR_ID = 'opencode'
export const OPENCODE_OWNER_PACKAGE = '@qiaozhi/orkest-executor-opencode'
export const OPENCODE_DISPLAY_NAME = 'OpenCode'

/** 持久授权选项置灰文案（UX-002 原文，裁决 #1）。 */
export const PERSISTENT_APPROVAL_UNAVAILABLE = 'OpenCode 不支持总是允许：Orkest 需要记录每一次批准'

/** 声明值（`approvals_active` 只由探测置位）。 */
export const DECLARED: CapabilityBits = capabilityBits({
  resume: true,
  stream_events: true,
  steer_followup: true,
  stop: true,
  approvals: true,
  per_turn_model: true,
  per_turn_effort: true,
})

/** 与协议族绑定的静态原因（探测时原样给出）。 */
/** 2.x 的能力差异（F040 FR-010）：一轮进行中第二个 `session/prompt` 被拒，运行中追加不可用。 */
export const V2_CAPABILITY_OVERRIDES: Partial<Record<CapabilityId, boolean>> = Object.freeze({ steer_followup: false })
export const V2_REASON_OVERRIDES: Partial<Record<CapabilityId, string>> = Object.freeze({
  steer_followup: 'OpenCode 2.x 一轮进行中不接受第二个 prompt（Session already has an active ACP prompt）：运行中追加不可用，请等本轮结束再派',
})

export const STATIC_REASONS: Partial<Record<CapabilityId, string>> = {
  resume: '`session/resume` 在新进程接管（零重放，门前探针 P6 / P8）；未声明时退回 `session/load` 并整段丢弃重放',
  stream_events: '`session/update` 逐条映射为统一事件（文本 / 思考 / 工具 / 用量），未知种类走 raw',
  structured_output: 'OpenCode 不支持结构化输出：本适配器以 ACP 文本流交付，未接入结构化输出通道',
  steer_followup: '在飞时同会话再发 `session/prompt`：追加进入同一轮，两个请求返回同一份结果（R-001 D），只结算一次',
  queue_followup: 'OpenCode 不支持排队：ACP 只有阻塞式 `session/prompt`，在飞时再发一次是同轮引导而不是排队（真排队需 `opencode serve`，R-001 §6.3）',
  stop: '`session/cancel` 通知 → 在途 `session/prompt` 以 `stopReason: cancelled` 返回（R-001 E）',
  approvals: '`session/request_permission` 反向请求；进程级注入 bash / edit / webfetch / orkest_* = ask、task = deny 后生效（FR-004）',
  rate_limits: 'OpenCode 不支持额度查询：没有只读额度接口，拿不到就是 unknown',
  per_turn_model: '每轮之前经 `session/set_config_option`（configId = model）切换，T005 实测当场生效',
  per_turn_effort: '每轮之前经 `session/set_config_option`（category = thought_level）切换；可选值随模型而变，不在清单里即拒绝',
}

/**
 * 不经审批、由 OpenCode 自行放行的工具（F018 IR-002）：注入只把 bash / edit / webfetch / orkest_* 设为 ask，
 * read / grep / glob 不发 `session/request_permission`（探针 O3），Orkest 的规则与红线管不到它们。
 */
export const UNPROMPTED_TOOL_CLASSES: readonly string[] = Object.freeze(['read', 'grep', 'glob'])

const READS_UNPROMPTED = 'OpenCode 的读取 / 搜索类工具（read / grep / glob）不经审批，红线不保护它们'

/**
 * 各档的已知例外（F018 IR-002，成员卡原样展示）。审批请求不带调用的实际起始目录（bash 的 `workdir` 在应答后才出现，
 * 探针 O6），摘要的 `cwd_source` 是 `unknown`：相对路径的删除无法判定是否越出工作区，一律弹卡（design §5.7）。
 * 严格档本就逐条来问，只剩读取类例外。
 */
export const TIER_EXCEPTIONS: Readonly<Partial<Record<ApprovalTier, string>>> = Object.freeze({
  strict: `${READS_UNPROMPTED}，严格档同样不弹卡`,
  standard: `${READS_UNPROMPTED}；调用的实际目录在审批时拿不到，相对路径的删除一律弹卡`,
  auto: `${READS_UNPROMPTED}；调用的实际目录在审批时拿不到，相对路径的删除一律弹卡`,
})
