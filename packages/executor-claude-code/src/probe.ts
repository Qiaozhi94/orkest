/**
 * 能力探测（FR-001 / FR-003 / FR-007 / FR-008）。
 *
 * 每个位都带**本机证据**才置位：
 * - `approvals_active` 由 `buildClaudeArgs()` 的产物（启动参数里真的有没有审批启用路径）
 *   × 本机 `permissions.allow` 的命中情况推导——**不由 `approvals` 推出**（AC-013）；
 * - `queue_followup` 恒 false 且原因写清「CLI 无排队方法，运行中写 stdin 是同轮引导」；
 * - `rate_limits` 恒 false 且原因写明「没有 codex 那样的对等方法，拿不到就是 unknown」；
 * - `structured_output` 置 false：CLI 有 `--json-schema`，但本适配器以 stream-json 交付、
 *   未接入该通道——「CLI 有」不等于「本适配器支持」，不得据此置 true。
 */

import type { AdapterProbe, ApprovalTier, CapabilityId } from '@qiaozhi/orkest-contracts'
import { detectionToProbe } from '@qiaozhi/orkest-cli-detection'
import type { CliDetection } from '@qiaozhi/orkest-cli-detection'

import { REQUIRED_PERMISSION_FLAGS, buildClaudeArgs, hasApprovalSurface } from './args.ts'
import { API_KEY_QUOTA_NOTE } from './quota.ts'
import type { QuotaRead } from './quota.ts'
import type { AllowSurface } from './settings.ts'
import { coversAllPromptableTools, describeAllowSurface } from './settings.ts'

/** 探测入参：CLI 探测结论 + 本机 allow 面。 */
export interface ProbeInput {
  readonly detection: CliDetection
  readonly allow: AllowSurface
  /** F014 FR-007：本次探测读到的订阅额度；缺省 = 本实例未注入读取器（或离线未读）。 */
  readonly quota?: QuotaRead
}

/**
 * 不经 Orkest 审批、由 CLI 自行放行的调用类（F018 IR-002，进执行器描述）：default 模式下命中用户本机 `permissions.allow`
 * 的调用不发 `can_use_tool`，Orkest 的规则与红线看不到它们（探针 claude-codex C6c / claude-cwd T005）。
 */
export const UNPROMPTED_TOOL_CLASSES: readonly string[] = Object.freeze(['命中本机 permissions.allow 的调用'])

/**
 * 各档的已知例外（F018 IR-002，成员卡原样展示）。严格档注入的 `permissions.ask`（`args.ts` 的 `STRICT_ASK_TOOLS`）压过本机 allow
 * （C6c / C7 实测），不写例外。
 */
export const TIER_EXCEPTIONS: Readonly<Partial<Record<ApprovalTier, string>>> = Object.freeze({
  strict: '严格档注入的 ask 只覆盖 Bash / Edit / Write / NotebookEdit / WebFetch；其余工具（如 WebSearch、你的 MCP 工具）命中本机 `permissions.allow` 时仍不来问 Orkest',
  standard: '命中你本机 `permissions.allow` 的调用不来问 Orkest，红线不保护它们',
  auto: '命中你本机 `permissions.allow` 的调用不来问 Orkest，红线不保护它们',
})

/** 与协议族绑定的静态原因（不随本机变化）。 */
const STATIC_REASONS: Partial<Record<CapabilityId, string>> = {
  resume: 'CLI 支持 `--resume <session_id>` 续接既有会话：新进程恢复到同一 session_id（F001 T016 实测）',
  stream_events: '`--output-format stream-json` 逐行输出原生帧，映射为统一事件流（十种 kind 全覆盖，未知帧走 raw）',
  structured_output: '本适配器以 stream-json 文本流交付，未接入 `--json-schema`：CLI 有该选项不等于本适配器支持，故置 false',
  steer_followup:
    '运行中写 stdin 的 user 帧：CLI 在工具边界把它注入当前轮（同一 result 内一并作答，不新起一轮）——F001 T016 实测',
  queue_followup:
    'CLI 无排队方法：运行中写 stdin 是同一轮内注入（引导语义），不是排队；排队追加的正确落点在 Dispatch（ADR-0009 §5）',
  stop: '`control_request{subtype:"interrupt"}` → `result.terminal_reason=aborted_streaming`（F001 T016 实测）',
  approvals:
    '协议支持反向 `control_request{subtype:"can_use_tool"}`，需以 `--permission-mode default --permission-prompt-tool stdio` 启动',
  per_turn_model: '模型只在进程启动时经 `--model <id>` 下发，同一会话的续派换不了（带模型续派会被拒绝）：换模型请新起一次执行',
  per_turn_effort: '深度只在进程启动时经 `--effort <level>` 下发（CLI 实测接受 low/medium/high/xhigh/max），同一会话的续派换不了：换深度请新起一次执行',
}

/** F014 FR-007：`rate_limits` 的原因——读到了写口径，读不出写原因（原因句与运行时信息的 `rateLimitsNote` 相同，这里自带前缀：能力位表的原因格没有别处加）。 */
function rateLimitsReason(offline: boolean, quota: QuotaRead | undefined): string {
  if (offline) return '离线：不读额度'
  if (quota === undefined) return '本适配器实例未启用额度读取（未注入读取器）'
  if (!quota.ok) return `额度读不出：${quota.reason}`
  return quota.windows.length === 0 ? API_KEY_QUOTA_NOTE : '经只读接口读取 5 小时 / 7 天窗口'
}

/** 组装 `AdapterProbe`；`approvals_active` 的证据串由启动参数与本机 allow 面推导。 */
export function buildProbe(input: ProbeInput): AdapterProbe {
  const offline = input.detection.state === 'offline'
  const approvalSurface = hasApprovalSurface(buildClaudeArgs())
  // 判据：本机 allow 面**没有覆盖全部可触发审批的工具** ⇒ 会产生审批请求。
  //
  // 2026-09-21 实测校正（此前的实现被一次网络故障误导过）：在 default 模式 +
  // `--permission-prompt-tool stdio` 下，非 allow 名单内的命令（实测 `rm -f <临时文件>`）
  // 确实会向宿主发 `can_use_tool` 请求——当时只是本机没有应答通道（`AbortError: Stream closed`）。
  // 反过来说：allow 面覆盖得再多，只要还有工具/命令形态没被覆盖，审批路径就是活的；
  // 只有「全覆盖」才敢判 false（那时工具会直接放行，`can_use_tool` 永不出现）。
  const allCovered = coversAllPromptableTools(input.allow)

  const capabilities: Partial<Record<CapabilityId, boolean>> = {
    resume: true,
    stream_events: true,
    structured_output: false,
    steer_followup: true,
    queue_followup: false,
    stop: true,
    approvals: true,
    // 探测专属位：本机当前是否真的会产生审批请求（协议支持不等于本机启用）。
    approvals_active: !offline && approvalSurface && !allCovered,
    // F014 FR-007：只由本次读到的额度决定（声明为 true；读不出时探测为 false 并给出原因）。
    rate_limits: input.quota?.ok === true,
    per_turn_model: false,
    per_turn_effort: false,
  }

  const reasons: Partial<Record<CapabilityId, string>> = { ...STATIC_REASONS, rate_limits: rateLimitsReason(offline, input.quota) }
  reasons.approvals_active = offline
    ? `离线（${input.detection.reason ?? '未给原因'}）：本机不可执行，approvals_active 按 false 处理（协议支持不等于本机启用）`
    : `启动参数${approvalSurface ? '已含' : '未含'} ${REQUIRED_PERMISSION_FLAGS.join(' ')}（据 buildClaudeArgs 的产物推导）；${describeAllowSurface(input.allow)}；`
      + '实测（2026-09-21）：default 模式下非 allow 名单内的命令会向宿主发出 can_use_tool 请求，'
      + '故只要 allow 面没有全覆盖，审批路径就是活的'

  // 版本告警不塞进能力位原因：它是 `AdapterRuntimeInfo.versionWarning` 的职责
  // （NFR-005 的显式告警位），两个口径混在一起会让「声明的能力被探测覆盖」这件事失真。
  return detectionToProbe(input.detection, capabilities, reasons)
}
