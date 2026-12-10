/**
 * 能力位声明与原因（F008 FR-002 / UX-001）。置灰文案由界面拼成「zcode 不支持<能力>：<原因>」（`core-ui` `GREYOUT_COPY`），
 * 所以这里的原因**不再**以「zcode 不支持」开头；停止的原因以「只能跑到自然结束」开头。
 *
 * `approvals_active` 是探测位（`PROBE_ONLY_CAPABILITY_IDS`），不在声明里赋值，由本机放行面推导（`settings.ts`）。
 */

import { capabilityBits } from '@qiaozhi/orkest-contracts'
import type { ApprovalTier, CapabilityBits, CapabilityId } from '@qiaozhi/orkest-contracts'

export const ZCODE_EXECUTOR_ID = 'zcode'
export const ZCODE_OWNER_PACKAGE = '@qiaozhi/orkest-executor-zcode'
export const ZCODE_DISPLAY_NAME = 'zcode'

/** 持久授权选项置灰文案（UX-002 原文，F007 裁决 #1）。 */
export const PERSISTENT_APPROVAL_UNAVAILABLE = 'zcode 不支持总是允许：Orkest 需要记录每一次批准'

/**
 * 声明值：`resume` 为 false（跨进程接管后续派需要客户端携带 provider 凭据，Q-006 裁决 (a)，它同时是共享层拒绝接管、
 * Core 换会话的依据）；`stop` / `steer_followup` / `queue_followup` 为 false（运行时回执成功却不生效）；
 * `rate_limits` 为 false（只有用量，没有额度，Q-002）；`per_turn_model` 为 false（换模型会改写用户配置，#17）。
 */
export const DECLARED: CapabilityBits = capabilityBits({
  stream_events: true,
  structured_output: true,
  approvals: true,
  per_turn_effort: true,
})

/** 与协议族绑定的静态原因（探测时原样给出）。 */
export const STATIC_REASONS: Partial<Record<CapabilityId, string>> = {
  resume: '新进程里 `session/resume` 后续派被拒（-32031：运行时模型需要客户端携带 provider 凭据，F008 Q-006）；重启或进程退出后续派换新会话并补全量上下文',
  stream_events: '`session/event` 逐条映射为统一事件（文本 / 思考 / 工具 / 用量），未知种类走 raw',
  structured_output: '`tool.updated` 覆盖工具完整生命周期，结果带 `success` 终态',
  approvals: '`interaction/requestPermission` 反向请求，按所选选项自带的 `response` 回传；成员一律以 build 模式运行',
  stop: '只能跑到自然结束（`session/stop` 回执成功却不停，上游运行时缺陷，R-001 §6.2）',
  steer_followup: '在飞时 `session/send` 回执 accepted 却静默丢弃（上游运行时缺陷，R-001 §6.2）',
  queue_followup: '运行时没有可靠的排队通道，在飞时的输入会被静默丢弃（R-001 §6.2）',
  rate_limits: '只有本机用量统计（`usage/stats`），没有额度窗口与重置时间（F008 Q-002）',
  per_turn_model: '换模型会改写用户 zcode 的默认模型（静默失效 #17），组合固定用 zcode 当前默认模型',
  per_turn_effort: '每轮之前经 `session/setThoughtLevel{persistAsWorkspaceLastUsed:false}` 设置，不写用户配置（门前探针 Q12 / Q12B）',
}

/** zcode 判为低风险、不来问的工具类别（F018 IR-002；`riskLevel = low` 的读 / 搜索类）。 */
export const UNPROMPTED_TOOL_CLASSES: readonly string[] = Object.freeze(['Read', 'Grep', 'Glob', 'LS'])

/** 低风险工具不经审批（`approvals_active` 原因恒含）。 */
export const LOW_RISK_NOTE = 'zcode 的低风险工具（读、搜索类，riskLevel = low）不经审批'

/** 本机钩子警示（配置了 `PermissionRequest` / `PreToolUse` 钩子时追加，design §9）。 */
export const HOOK_WARNING = '本机 zcode 钩子在成员进程里运行，可能抢在 Orkest 之前应答审批或改写调用参数，且无法从 Orkest 侧关闭'

/** PreToolUse 放行不可见（恒含）。 */
export const PRE_TOOL_USE_INVISIBLE = 'PreToolUse hook 的放行不可见'

/**
 * 各档的已知例外（F018 IR-002，成员卡原样展示）。
 * @param hooks - 是否检测到会抢答审批的钩子配置。
 */
export function tierExceptionsOf(hooks: boolean): Readonly<Partial<Record<ApprovalTier, string>>> {
  const reads = '只读命令由 zcode 判为低风险，不经审批'
  return Object.freeze({ strict: hooks ? `${reads}；${HOOK_WARNING}` : reads })
}
