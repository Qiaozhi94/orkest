/**
 * 审批卡的纯逻辑（T036）：参数摘要、工具名、呈现态。与视图分开，便于直接单测。
 *
 * 详情形状随执行器：codex 是整条服务端请求 `{ method, params }`（命令在 `params.command`，旧版 `execCommandApproval` 为数组；
 * BUG-20261007003），claude 是 `can_use_tool` 请求原样
 * （`{ tool_name, display_name, input: { command | file_path … } }`），ACP 族由适配器规整成 claude 同形，
 * 原请求留在 `toolCall`（`{ title, rawInput }`，命令原文在 `title` 里）。摘要只作提示，完整参数在执行器侧。
 * @module @qiaozhi/orkest-core-ui/client/approval-model
 */
import type { ExecutionStreamItem } from '@qiaozhi/orkest-core-service/types'

import type { ExecutionLive } from './data/store.ts'

export type ApprovalStatus = 'pending' | 'allow' | 'deny' | 'answered' | 'expired'

const SUMMARY_KEYS = ['command', 'file_path', 'path', 'file', 'url'] as const

function parse(detailJson: string | undefined): Record<string, unknown> | undefined {
  if (detailJson === undefined) return undefined
  try {
    const d = JSON.parse(detailJson) as unknown
    return typeof d === 'object' && d !== null ? (d as Record<string, unknown>) : undefined
  } catch { return undefined }
}

function pick(record: Record<string, unknown> | undefined): string | undefined {
  if (record === undefined) return undefined
  for (const key of SUMMARY_KEYS) if (typeof record[key] === 'string') return record[key] as string
  const command = record.command
  if (Array.isArray(command) && command.every(w => typeof w === 'string')) return command.join(' ')
  return undefined
}

/** Codex 的服务端请求：`{ method, params }`。不是这个形状返回 undefined。 */
function codexParams(d: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (typeof d?.method !== 'string' || typeof d.params !== 'object' || d.params === null) return undefined
  return d.params as Record<string, unknown>
}

/** Codex 请求类型 → 工具的可读名（BUG-20261007003）。 */
function codexToolName(method: string): string {
  if (/commandExecution|execCommand/i.test(method)) return 'Shell'
  if (/fileChange|applyPatch/i.test(method)) return '文件修改'
  if (/permissions/i.test(method)) return '权限'
  return ''
}

/**
 * 参数摘要：命令 / 文件路径优先（平铺或嵌在 `input` 里），否则压成一行 JSON（截到 200 字）。
 * F018：压成 JSON 时去掉 `input.cwd` / `toolCall.rawInput.cwd`——ACP 的这个值恒为会话目录，不是调用实际的起始目录，不得显示成调用目录。
 */
export function detailSummary(detailJson: string | undefined): string {
  if (detailJson === undefined) return ''
  const d = parse(detailJson)
  const input = d?.input
  const params = codexParams(d)
  if (params !== undefined) {
    // Codex：命令 / 路径，其次请求自带的原因；都没有就只给类型，不把 JSON-RPC 原文（threadId / itemId …）摆上卡
    const reason = typeof params.reason === 'string' && params.reason.length > 0 ? params.reason : undefined
    const grant = typeof params.grantRoot === 'string' ? `（申请写入 ${params.grantRoot}）` : ''
    return pick(params) ?? (reason !== undefined ? `${reason}${grant}` : grant.length > 0 ? grant.slice(1, -1) : '')
  }
  const found = pick(d) ?? pick(typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : undefined) ?? acpSummary(d?.toolCall)
  if (found !== undefined) return found
  const text = d === undefined ? detailJson : JSON.stringify(withoutSessionCwd(d))
  return text.length > 200 ? `${text.slice(0, 200)}…` : text
}

function omitCwd(value: unknown): unknown {
  if (typeof value !== 'object' || value === null || !('cwd' in value)) return value
  const { cwd: _cwd, ...rest } = value as Record<string, unknown>
  return rest
}

function withoutSessionCwd(d: Record<string, unknown>): Record<string, unknown> {
  const toolCall = d.toolCall
  const call = typeof toolCall === 'object' && toolCall !== null ? toolCall as Record<string, unknown> : undefined
  return {
    ...d, ...('input' in d ? { input: omitCwd(d.input) } : {}),
    ...(call === undefined || !('rawInput' in call) ? {} : { toolCall: { ...call, rawInput: omitCwd(call.rawInput) } }),
  }
}

/** ACP 原形状（`toolCall.rawInput` 的命令 / 路径，其次 `toolCall.title`——ACP 把命令原文放在标题里；F007-CODE-004）。 */
function acpSummary(toolCall: unknown): string | undefined {
  if (typeof toolCall !== 'object' || toolCall === null) return undefined
  const call = toolCall as { rawInput?: unknown; title?: unknown }
  const raw = typeof call.rawInput === 'object' && call.rawInput !== null ? pick(call.rawInput as Record<string, unknown>) : undefined
  return raw ?? (typeof call.title === 'string' && call.title.length > 0 ? call.title : undefined)
}

/** 风险等级的界面名（zcode 审批请求的 `riskLevel`，F008 UX-002）；认不出的原样显示。 */
const RISK_LABELS: Readonly<Record<string, string>> = { low: '低', medium: '中', high: '高' }

/**
 * 审批详情里执行器给的风险等级与发起方（F008 UX-002 / design §6）：`riskLevel` → 「风险：中」；子 agent 发起的请求
 * （`subagent` 为其 description）→ 「子 agent：<description>」。没有就不显示。
 */
export function approvalContextOf(detailJson: string | undefined): { readonly risk?: string; readonly subagent?: string } {
  const d = parse(detailJson)
  const risk = typeof d?.riskLevel === 'string' && d.riskLevel.length > 0 ? `风险：${RISK_LABELS[d.riskLevel] ?? d.riskLevel}` : undefined
  const subagent = typeof d?.subagent === 'string' ? `子 agent：${d.subagent.length > 0 ? d.subagent : '（未给说明）'}` : undefined
  return { ...(risk === undefined ? {} : { risk }), ...(subagent === undefined ? {} : { subagent }) }
}

/** 工具名（claude 的 `tool_name` / `display_name`，或通用 `name`；codex 按请求类型给可读名）；没有就空。 */
export function toolNameOf(detailJson: string | undefined): string {
  const d = parse(detailJson)
  if (codexParams(d) !== undefined) return codexToolName(d?.method as string)
  for (const key of ['display_name', 'tool_name', 'name']) if (typeof d?.[key] === 'string') return d[key] as string
  return ''
}

/** 审批卡上的一个按钮：`decision` 缺省 = 不可点（`unavailable` 写明原因）。 */
export interface ApprovalChoice {
  readonly key: string
  readonly label: string
  readonly decision?: 'allow' | 'deny'
  readonly unavailable?: string
}

/** 缺省二选（执行器没给选项：Claude / Codex）。 */
const DEFAULT_CHOICES: readonly ApprovalChoice[] = [
  { key: 'allow', label: '允许', decision: 'allow' },
  { key: 'deny', label: '拒绝', decision: 'deny' },
]

/** 选项种类的界面名（与基线稿 VS-15 一致）；认不出的种类用执行器给的名字。 */
const OPTION_LABELS: Readonly<Record<string, string>> = { allow_once: '允许一次', allow_always: '始终允许', reject_once: '拒绝', reject_always: '始终拒绝', deny: '拒绝' }

/** 只有单次的允许 / 拒绝可点：应答通道只送 allow / deny（`scope: 'once'`），别的种类点了就不是它写的那回事。 */
const DECISIONS: Readonly<Record<string, 'allow' | 'deny'>> = { allow_once: 'allow', reject_once: 'deny', deny: 'deny' }

/** 执行器自带的持久允许类选项：记在 CLI 内部、之后的同类调用不再经过 Room（F018 FR-005 改由 Orkest 记住）。 */
const PERSISTENT_ALLOW = new Set(['allow_always', 'allow_project'])

/** 持久允许类选项的置灰提示（F018 FR-005，基线稿 VS-15「由 Orkest 记住」）。 */
export function persistentOptionNote(executorName: string, label: string): string {
  return `${executorName} 的「${label}」记在 CLI 内部、之后的调用不再经过 Orkest：由 Orkest 记住——用下面的「记住此规则（本项目）」`
}

/**
 * 审批卡的按钮（F007 IR-004 / UX-002）：按执行器给的选项与顺序渲染；没有选项（或读不出）保持「允许 / 拒绝」二选。
 * 持久允许类选项一律置灰、提示「由 Orkest 记住」（F018 FR-005，取代执行器给的原因）；执行器标了 `unavailable` 的其余选项原样置灰；
 * 单次允许 / 拒绝以外的种类即使没标也置灰，文案套「<执行器> 不支持<选项>：<原因>」。
 * @param optionsJson - 条目里的 `optionsJson`。
 * @param executorName - 执行器显示名。
 */
export function approvalChoicesOf(optionsJson: string | undefined, executorName: string): readonly ApprovalChoice[] {
  let raw: unknown
  try { raw = optionsJson === undefined ? undefined : JSON.parse(optionsJson) } catch { raw = undefined }
  if (!Array.isArray(raw) || raw.length === 0) return DEFAULT_CHOICES
  return raw.flatMap((o, index): ApprovalChoice[] => {
    if (typeof o !== 'object' || o === null) return []
    const { id, kind, label, unavailable } = o as { id?: unknown; kind?: unknown; label?: unknown; unavailable?: unknown }
    const k = typeof kind === 'string' ? kind : ''
    const name = OPTION_LABELS[k] ?? (typeof label === 'string' && label.length > 0 ? label : k)
    const key = typeof id === 'string' && id.length > 0 ? id : `option-${String(index)}`
    if (PERSISTENT_ALLOW.has(k)) return [{ key, label: name, unavailable: persistentOptionNote(executorName, name) }]
    if (typeof unavailable === 'string' && unavailable.length > 0) return [{ key, label: name, unavailable }]
    const decision = DECISIONS[k]
    if (decision === undefined) return [{ key, label: name, unavailable: `${executorName} 不支持${name}：Orkest 只转交单次的允许 / 拒绝` }]
    return [{ key, label: name, decision }]
  })
}

/**
 * 一条审批请求当前的呈现态：本页应答过 → 决定；之后还有进展 → 已应答；执行已结束而没有进展 → 已失效。
 * 执行器在请求之后最后报的状态仍是 awaiting_approval 时，之后的工具 / 文本事件不算进展：同一步里并行的
 * 免审批工具（OpenCode 的 read）照常出事件，不能据此把还在等的审批判成已应答、收掉按钮。
 * 但请求之后执行器报过 running，说明这条请求已被应答、执行恢复过：即使此刻又在等**下一条**审批，本卡也是已应答
 * （BUG-20260929010：同一轮串行多次审批时，旧卡不能跟着回落成待批准）。三类执行器都只在**没有待答请求**时报 running
 * （F018-CODE-004：并行两张时答掉一张不报，适配器测试锁住）。「仍在等」看执行器最后报的状态（不限于请求之后）：
 * Codex 先报 awaiting_approval 再给请求，并行的第二张之后可能再没有状态，只有已答那张的工具事件。
 */
export function approvalStatusOf(live: ExecutionLive, index: number, observed: string | undefined): ApprovalStatus {
  const item = live.items[index] as ExecutionStreamItem
  const decided = item.requestId === undefined ? undefined : live.answered[item.requestId]
  if (decided !== undefined) return decided
  const later = live.items.slice(index + 1)
  if (later.some(i => i.kind === 'status' && i.state === 'running')) return 'answered'
  const stillWaiting = live.items.findLast(i => i.kind === 'status')?.state === 'awaiting_approval'
  const progressed = !stillWaiting && later.some(i => i.kind === 'text' || i.kind === 'tool_use' || (i.kind === 'status' && i.state === 'running'))
  if (progressed) return 'answered'
  if (live.ended || (observed !== undefined && observed !== 'waiting_approval' && observed !== 'running' && observed !== 'starting')) return 'expired'
  return 'pending'
}
