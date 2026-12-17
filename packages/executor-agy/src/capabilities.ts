/**
 * agy 执行器的身份与能力位（F047 FR-006 / UX-002 / UX-004、design §4「审批」）。
 *
 * 置灰文案一律「agy 不支持<能力>：<原因>」。`approvals_active` 只由探测置位（不声明）。
 */

import { capabilityBits } from '@qiaozhi/orkest-contracts'
import type { ApprovalTier, CapabilityBits, CapabilityId, ExecutorDescriptor } from '@qiaozhi/orkest-contracts'

export const AGY_EXECUTOR_ID = 'agy'
export const AGY_OWNER_PACKAGE = '@qiaozhi/orkest-executor-agy'
export const AGY_DISPLAY_NAME = 'agy'

/** 持久授权选项置灰文案（agy 的 `request_permission` 只给 `allow_once` / `reject_once`，R-010 `perm.request`）。 */
export const PERSISTENT_APPROVAL_UNAVAILABLE = 'agy 只提供允许一次 / 拒绝一次：Orkest 需要记录每一次批准，「记住」由 Orkest 在派工层判定'

/** UX-002 原文：运行中追加不可用的原因。 */
export const MID_TURN_UNSUPPORTED = 'agy 运行中只排队，不能插入当前这一轮'

/**
 * 声明值（FR-006 / BUG-20261217002）：续接、流式、停止、审批、按轮换模型 / 深度、额度读取可用；
 * 引导与排队不可用（agy 运行中只排队，`executor-acp` 的引导语义不适用，真排队属 Dispatch 层，ADR-0009 §5）。
 */
export const DECLARED: CapabilityBits = capabilityBits({
  resume: true,
  stream_events: true,
  stop: true,
  approvals: true,
  rate_limits: true,
  per_turn_model: true,
  per_turn_effort: true,
})

// 界面经 `unsupportedCopyOf` 拼成「agy 不支持<能力>：<原因>」：原因本身不再带这个前缀，也不带内部编号（基线稿检视）。
export const STATIC_REASONS: Partial<Record<CapabilityId, string>> = Object.freeze({
  resume: '`session/resume` 在新进程里续接私有目录里的同一会话：不回放历史、上下文完整；回执不带会话配置，续接后先设 mode 再按组合设模型与深度',
  stream_events: '`session/update` 逐条映射为统一事件（文本 / 思考 / 工具 / 用量），未知种类走 raw',
  structured_output: '成员以 ACP 文本流交付，没有结构化输出通道',
  steer_followup: `${MID_TURN_UNSUPPORTED}：再发一次 prompt 会排到本轮之后，不是同轮引导`,
  queue_followup: `${MID_TURN_UNSUPPORTED}：真排队要由 Orkest 的派工层来做，还没有`,
  stop: '`session/cancel` 通知 → 在途 `session/prompt` 以 `stopReason: cancelled` 返回',
  approvals: '`session/request_permission` 反向请求（选项只有允许一次 / 拒绝一次）；三档一律 mode = default，shell 命令与 /tmp 以外的编辑都来问',
  rate_limits: '经 `agy usage --json` 读取各模型分组的 5H / 7D 额度窗口（按账号私有目录隔离）',
  per_turn_model: '每轮之前经 `session/set_config_option`（configId = model）切换',
  per_turn_effort: '每轮之前经 `session/set_config_option`（category = thought_level）切换；可选值随模型而变，不在清单里即拒绝',
})

/**
 * 不经审批、由 agy 自行放行的工具类（F018 IR-002；T014 / T020 实测）：临时目录（/tmp）里的文件写入与网页搜索。
 * `/tmp` 以外的编辑都来问（工作区、家目录、/data/projects）。
 */
export const UNPROMPTED_TOOL_CLASSES: readonly string[] = Object.freeze(['edit（仅临时目录 /tmp 内）', 'web_search'])

/** UX-004 原文：严格档成员卡写明的例外。 */
export const TMP_AND_SEARCH_UNPROMPTED = 'agy 在临时目录（/tmp）写文件与网页搜索不会来问'

/** 各档已知例外（F018 IR-002，成员卡原样展示）。 */
export const TIER_EXCEPTIONS: Readonly<Partial<Record<ApprovalTier, string>>> = Object.freeze({
  strict: `${TMP_AND_SEARCH_UNPROMPTED}；其余命令与编辑每次都来问，结果先于审批到达即结束成员进程（运行期闸）`,
  standard: TMP_AND_SEARCH_UNPROMPTED,
  auto: TMP_AND_SEARCH_UNPROMPTED,
})

/** 描述符（ACP 族）。 */
export const AGY_DESCRIPTOR: ExecutorDescriptor = Object.freeze({
  id: AGY_EXECUTOR_ID,
  ownerPackage: AGY_OWNER_PACKAGE,
  protocolFamily: 'acp',
  capabilities: DECLARED,
  unprompted_tool_classes: UNPROMPTED_TOOL_CLASSES,
  tier_exceptions: TIER_EXCEPTIONS,
})
