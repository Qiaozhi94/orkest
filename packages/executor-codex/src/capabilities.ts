/**
 * 能力位：声明是候选，探测为准（FR-001 / AC-003 / AC-013）。
 *
 * 两条纪律：
 * 1. `approvals_active` **只能由探测得出**（`PROBE_ONLY_CAPABILITY_IDS`），且必须带可读原因——
 *    「协议支持审批」不等于「本机真的会产生审批请求」（R-001 实测：opencode 本机没有 permission
 *    配置时工具静默执行；zcode 按 riskLevel 分流）。codex 的对应事实是 `approvalPolicy` /
 *    `sandbox`：`never` 或 `danger-full-access` 下不会请求审批。F018 起 `approvalPolicy` 按任务审批档逐轮下发
 *    （严格 `untrusted`、标准 / 自动 `on-request`），一个位表达不了逐任务的档位，故按缺省档（`standard`）评估，原因里写明。
 * 2. 探测只报告**真的观测到**的位；离线时一位都不报告，由合并规则退回声明值。
 */

import { capabilityBits, type AdapterProbe, type ExecutorDescriptor } from '@qiaozhi/orkest-contracts'
import { detectionToProbe, type CliDetection } from '@qiaozhi/orkest-cli-detection'

import { CODEX_EXECUTOR_ID, CODEX_OWNER_PACKAGE, type CodexApprovalPolicy, type CodexSandbox } from './types.ts'

/** `approvals_active` 的判定依据。 */
export interface CodexApprovalEvidence {
  readonly state: 'online' | 'offline'
  /** 离线原因（`state === 'offline'` 时必填）。 */
  readonly offlineReason?: string
  /** 缺省档（`standard`）下适配器将发给 `thread/start|resume` / `turn/start` 的审批策略。 */
  readonly approvalPolicy?: CodexApprovalPolicy
  /** 适配器将发给 `thread/start` 的沙箱策略。 */
  readonly sandbox?: CodexSandbox
  /** CLI 在缺省档会话的 `thread/start|resume` 应答里实报的审批策略（有则是**硬证据**，优先于配置推断）。 */
  readonly observedApprovalPolicy?: string
  /** CLI 在 `thread/start` 应答里实报的沙箱策略。 */
  readonly observedSandbox?: string
}

/** 每条在线原因的尾注（F018）：说明审批策略按档下发、本位按缺省档评估。 */
export const PER_TIER_NOTE =
  'approvalPolicy 按任务审批档逐轮下发（严格档 untrusted、标准 / 自动档 on-request，三档都显式 approvalsReviewer=user），本位按缺省档（标准）评估：严格档的成员非可信命令一律先问'

/**
 * 本机是否真的会产生审批请求（探测专属位，必须由证据推导）。
 *
 * 判定表（`policy` 取 CLI 实报值优先，否则取本适配器将发送的值）：
 * - 离线 → false（观测不到）；
 * - `never` → false（codex 明确不请求审批）；
 * - `danger-full-access` → false（命令不受沙箱约束，无审批可言）；
 * - `untrusted` → true（非可信命令一律先问；F001 T033 实测形态）；
 * - `on-request` → **false**：由模型决定何时请求审批，本机是否「真的会产生」无法由配置判定，
 *   按 false 处理并写清原因——宁可让 UI 置灰，也不制造「审批已转交」的假阳性（AC-013）。
 * @param evidence - 探测到的本机证据。
 */
export function approvalsActiveFor(evidence: CodexApprovalEvidence): { active: boolean; reason: string } {
  if (evidence.state === 'offline') return evaluate(evidence)
  const verdict = evaluate(evidence)
  return { active: verdict.active, reason: `${verdict.reason}；${PER_TIER_NOTE}` }
}

function evaluate(evidence: CodexApprovalEvidence): { active: boolean; reason: string } {
  if (evidence.state === 'offline') {
    return {
      active: false,
      reason: `适配器离线（${evidence.offlineReason ?? '未给原因'}）：无法确认本机是否会产生审批请求`,
    }
  }
  const observed = evidence.observedApprovalPolicy
  const policy = observed ?? evidence.approvalPolicy
  const sandbox = observed === undefined ? evidence.sandbox : evidence.observedSandbox
  const source =
    observed === undefined
      ? `本适配器在缺省档将发送的参数（approvalPolicy=${String(policy ?? '未指定')}、sandbox=${String(sandbox ?? '未指定')}）`
      : `CLI 在缺省档会话的 thread/start 应答里实报（approvalPolicy=${observed}、sandbox=${String(evidence.observedSandbox ?? '未报告')}）`

  if (policy === 'never') {
    return { active: false, reason: `${source}：approvalPolicy=never，codex 不会发出审批请求（工具按沙箱策略直接执行）` }
  }
  if (sandbox === 'danger-full-access') {
    return { active: false, reason: `${source}：sandbox=danger-full-access，命令不受沙箱约束，codex 不会请求审批` }
  }
  if (policy === 'untrusted') {
    return { active: true, reason: `${source}：untrusted 下非可信命令一律先请求审批（F001 T033 实测形态）` }
  }
  if (policy === 'on-request') {
    return {
      active: false,
      reason: `${source}：on-request 由模型决定何时请求审批，本机是否真的会产生审批请求判定不出来，按 false 处理（不猜；协议支持见 approvals 位）`,
    }
  }
  return { active: false, reason: `${source}：生效的审批策略未知，按 false 处理（不猜）` }
}

/** 在线探测时每个能力位的可读原因（AC-003：原因必须说明依据）。 */
export const CAPABILITY_REASONS = {
  resume: 'thread/resume：新进程可续接同一 thread（0.154.0 协议方法 + F001 实测）',
  stream_events: 'item/* 通知：agentMessage / reasoning 的 delta 与工具项 item/started|completed（F001 实测）',
  steer_followup: 'turn/steer（必须带 expectedTurnId）：活动轮次内的引导追加（F001 实测）',
  queue_followup:
    'app-server 无入队方法，只有 turn/steer：活动轮次中 turn/start 只返回当前 turn id，也不产生 thread/queue/changed（0.154.0 实测）',
  stop: 'turn/interrupt{threadId, turnId}：停止当前轮（F001 实测）',
  approvals: 'item/commandExecution|fileChange|permissions/requestApproval 三类服务端请求（0.154.0 schema + F001 T033 实测）',
  rate_limits: 'account/rateLimits/read 返回 primary / secondary 窗口（0.154.0 schema）',
  per_turn_model: 'turn/start.model：按次覆盖模型（0.154.0 schema）',
  per_turn_effort: 'turn/start.effort：按次覆盖推理深度（0.154.0 schema）',
  structured_output:
    '协议有 turn/start.outputSchema，但本适配器 v0.1 未透出该入口（AdapterOpenInput 无 outputSchema 字段），按未支持置位',
} as const

/** 描述符的声明值（候选；探测值优先，见 `codexProbe`）。 */
export function codexDescriptor(
  executorId: string = CODEX_EXECUTOR_ID,
  ownerPackage: string = CODEX_OWNER_PACKAGE,
): ExecutorDescriptor {
  return {
    id: executorId,
    ownerPackage,
    protocolFamily: 'codex_app_server',
    capabilities: capabilityBits({
      resume: true,
      stream_events: true,
      approvals: true,
      // 探测专属位：声明不是依据，这里恒 false，实际值来自 probe。
      approvals_active: false,
      per_turn_model: true,
      per_turn_effort: true,
      structured_output: false,
      queue_followup: false,
      steer_followup: true,
      stop: true,
      rate_limits: true,
    }),
  }
}

/**
 * 探测结论 → `AdapterProbe`。
 *
 * 离线时一位都不报告（`detectionToProbe` 会填 `offlineReason`）：能力合并规则会退回声明值并
 * 注明「适配器离线」。在线时报告全部已观测位，`approvals_active` 由 {@link approvalsActiveFor} 推导。
 * @param detection - runner 的 CLI 探测结论。
 * @param evidence - 本机审批证据（配置 + 本次进程内 CLI 实报值）。
 */
export function codexProbe(detection: CliDetection, evidence: Omit<CodexApprovalEvidence, 'state' | 'offlineReason'>): AdapterProbe {
  if (detection.state === 'offline') return detectionToProbe(detection)
  const approvals = approvalsActiveFor({ state: 'online', ...evidence })
  return detectionToProbe(
    detection,
    {
      resume: true,
      stream_events: true,
      steer_followup: true,
      queue_followup: false,
      stop: true,
      approvals: true,
      approvals_active: approvals.active,
      rate_limits: true,
      per_turn_model: true,
      per_turn_effort: true,
      structured_output: false,
    },
    { ...CAPABILITY_REASONS, approvals_active: approvals.reason },
  )
}
