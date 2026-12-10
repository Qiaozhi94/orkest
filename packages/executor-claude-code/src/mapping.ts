/**
 * claude 原生帧 → 统一 `ExecutorEvent`（FR-004 / design §4 的映射表）。
 *
 * 纯函数：不碰进程、不持状态、不打时序戳（`at` / `elapsedMs` 由会话层用 `stampEvent` 补齐，
 * 因为「本次执行被受理的时刻」只有会话层知道）。无法归类的帧一律走 `raw` 并带原生 `type`，
 * 保证映射不丢信息（design §4）。
 */

import type { ApprovalKind, ApprovalSubject, ContextUsage, ExecutorEventDraft, TokenUsage } from '@qiaozhi/orkest-contracts'
import { nextWallClock, parseClockText } from '@qiaozhi/orkest-contracts'

import type { ClaudeContentBlock, ClaudeFrame, ClaudeUsage } from './types.ts'

/** claude 工具名 → 归一审批种类（与 codex 侧共用同一套 `ApprovalKind`）。 */
export function approvalKindForTool(toolName: string): ApprovalKind {
  switch (toolName) {
    case 'Bash':
    case 'BashOutput':
    case 'KillShell':
      return 'command_execution'
    case 'Write':
    case 'Edit':
    case 'MultiEdit':
    case 'NotebookEdit':
      return 'file_write'
    case 'WebFetch':
    case 'WebSearch':
      return 'network'
    default:
      return 'other'
  }
}

/**
 * 用量归一：两段缓存计入 `totalTokens`（CLI 只给分段，不给总数）。
 * 四项全为 0 / 缺失时返回 `undefined`——不把「没有用量帧」写成 0。
 */
export function toTokenUsage(usage: ClaudeUsage | undefined): TokenUsage | undefined {
  if (usage === undefined) return undefined
  const input = usage.input_tokens ?? 0
  const output = usage.output_tokens ?? 0
  const cacheRead = usage.cache_read_input_tokens ?? 0
  const cacheCreate = usage.cache_creation_input_tokens ?? 0
  if (input + output + cacheRead + cacheCreate === 0) return undefined
  return {
    inputTokens: usage.input_tokens,
    outputTokens: usage.output_tokens,
    totalTokens: input + output + cacheRead + cacheCreate,
  }
}

function raw(sourceType: string, payload: unknown): ExecutorEventDraft {
  return { kind: 'raw', sourceType, payload }
}

function mapAssistant(frame: ClaudeFrame): ExecutorEventDraft[] {
  const content = frame.message?.content
  if (!Array.isArray(content)) return [raw('assistant', frame)]
  const drafts: ExecutorEventDraft[] = []
  for (const block of content) {
    drafts.push(...mapBlock(block))
  }
  return drafts
}

/** assistant 的 content block：text / thinking / tool_use 三类，其余留 raw。 */
function mapBlock(block: ClaudeContentBlock): ExecutorEventDraft[] {
  switch (block.type) {
    case 'text':
      return [{ kind: 'text', delta: block.text ?? '' }]
    case 'thinking':
      return [{ kind: 'thinking', delta: block.thinking ?? '' }]
    case 'tool_use':
    case 'server_tool_use':
      return [{ kind: 'tool_use', callId: block.id ?? '', name: block.name ?? '', input: block.input ?? {} }]
    default:
      return [raw(`assistant:${block.type ?? 'unknown'}`, block)]
  }
}

/** user 帧：CLI 用 tool_result 回灌工具结果；`--replay-user-messages` 下还会回显用户文本。 */
function mapUser(frame: ClaudeFrame): ExecutorEventDraft[] {
  const content = frame.message?.content ?? frame.content
  if (!Array.isArray(content)) return [raw('user', frame)]
  const drafts: ExecutorEventDraft[] = []
  for (const block of content) {
    if (block.type === 'tool_result') {
      // 终态规范到顶层 status（F018 design §4「结果状态保真」第 1 条）：会话映射据它写错误标志，留痕据它分「已执行 / 未成功」。
      const isError = block.is_error === true
      drafts.push({
        kind: 'tool_result',
        callId: block.tool_use_id ?? '',
        output: { content: block.content, isError },
        status: isError ? 'failed' : 'completed',
      })
    } else {
      drafts.push(raw('user', block))
    }
  }
  return drafts
}

/**
 * `result` 帧：一轮的结束。
 *
 * **失败轮只发 `error`，不发 `turn_completed`**（检视 F002-CODE-008）：共享层的
 * `SessionEventMapper` 在第一个终态那一刻就关轮，先发 `turn_completed` 会把这一轮
 * 永久记成 `reason=completed`，随后的 error 落在已闭合的轮上被丢弃——日志里再也看不出
 * 它其实失败了。两个终态并存本身也与 AC-014「终态由 turn_completed / error 给出」相悖。
 */
function mapResult(frame: ClaudeFrame, ctx: MapContext): ExecutorEventDraft[] {
  if (frame.is_error) {
    // BUG-20261004008：被额度挡下的轮次 CLI 报 `terminal_reason = api_error`，不分类就会落成 protocol（「执行器协议错误」）。
    // 判据优先用本轮的结构化事件（`rate_limit_event.status = rejected`），CLI 没发事件时再认它的原文；message 保留 CLI 原文（含重置时刻）。
    const limited = ctx.rateLimitRejected === true || isLimitText(frame.result)
    return [{
      kind: 'error',
      code: limited ? 'rate_limited' : frame.terminal_reason ?? frame.subtype ?? 'result_error',
      message: frame.result ?? 'claude result is_error',
      ...(limited ? limitResetOf(ctx, frame.result) : {}),
    }]
  }
  const usage = toTokenUsage(frame.usage)
  const context = toContextUsage(frame.modelUsage, ctx.lastAssistant)
  return [{ kind: 'turn_completed', ...(usage === undefined ? {} : { usage }), ...(context === undefined ? {} : { context }) }]
}

/**
 * F014 T016：上下文占用——本轮最后一次主线 API 调用的 input + cacheRead + cacheCreation（就是当前上下文的大小），窗口取 `modelUsage` 里该模型的 `contextWindow`。
 *
 * **不能用 `modelUsage` 的 token 数**（F014-CODE-001）：它按 API 调用累加，一轮调工具 4 次读数就是当前上下文的 5 倍（真实 CLI 实测 26824 → 142307）。
 * 没有主线 assistant 帧或读不到窗口时不给（不估算）。
 */
export function toContextUsage(modelUsage: ClaudeFrame['modelUsage'], last: LastAssistantUsage | undefined): ContextUsage | undefined {
  if (last === undefined) return undefined
  const entries = Object.entries(modelUsage ?? {})
  const positive = (w: unknown): number | undefined => (typeof w === 'number' && w > 0 ? w : undefined)
  const exact = entries.find(([name]) => name === last.model)?.[1]?.contextWindow
  // CLI 可能给 modelUsage 的键加后缀（如 `[1m]`）：名字互相包含也算同一个模型；对不上就不给（不估算，F014-CODE-021）。
  const near = entries.find(([name]) => last.model !== undefined && (name.includes(last.model) || last.model.includes(name)))?.[1]?.contextWindow
  const window = positive(exact) ?? positive(near)
  if (window === undefined) return undefined
  return { used: (last.usage.input_tokens ?? 0) + (last.usage.cache_read_input_tokens ?? 0) + (last.usage.cache_creation_input_tokens ?? 0), window }
}

/** 非空字符串才算取到（字段取不到就不填，不猜：contracts `ApprovalSubject`）。 */
function textField(record: unknown, key: string): string | undefined {
  if (typeof record !== 'object' || record === null) return undefined
  const value = (record as Record<string, unknown>)[key]
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

/** URL → 主机名；解析不了返回 undefined。 */
function hostOf(url: string | undefined): string | undefined {
  if (url === undefined) return undefined
  try {
    const host = new URL(url).hostname
    return host.length > 0 ? host : undefined
  } catch {
    return undefined
  }
}

/**
 * `can_use_tool` 请求 → 归一化调用摘要（F018 IR-001，design §4 Claude 行）。
 *
 * cwd 取工作区、来源 `per_command`：成员进程带 `CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR=1`（`isolation.ts`，T005 实测），
 * 每条 Bash 都从工作区起跑；命令内部的 `cd` 由 Core 按 design §5.7 解析。不知道工作区时如实报 `unknown`。
 * @param request - `control_request.request`（`tool_name` / `tool_use_id` / `input`）。
 * @param workspace - 本进程的工作目录（拉起时的 cwd）。
 */
export function approvalSubjectOf(request: NonNullable<ClaudeFrame['request']>, workspace?: string): ApprovalSubject {
  const tool = String(request.tool_name ?? '')
  const input = request.input
  const callId = typeof request.tool_use_id === 'string' && request.tool_use_id.length > 0 ? request.tool_use_id : undefined
  const command = tool === 'Bash' ? textField(input, 'command') : undefined
  const path = tool === 'Edit' || tool === 'Write' || tool === 'MultiEdit' ? textField(input, 'file_path')
    : tool === 'NotebookEdit' ? textField(input, 'notebook_path') : undefined
  const domain = tool === 'WebFetch' ? hostOf(textField(input, 'url')) : undefined
  return {
    tool,
    ...(callId === undefined ? {} : { call_id: callId }),
    ...(command === undefined ? {} : { command }),
    ...(path === undefined ? {} : { paths: [path] }),
    ...(domain === undefined ? {} : { domain }),
    ...(workspace === undefined ? { cwd_source: 'unknown' as const } : { cwd: workspace, cwd_source: 'per_command' as const }),
  }
}

/** 反向控制请求：`can_use_tool` 是审批，其余（含 CLI 侧取消）留 raw。宿主工具的请求在会话层先被分流（`host-tool-relay.ts`），到不了这里。 */
function mapControlRequest(frame: ClaudeFrame, ctx: MapContext): ExecutorEventDraft[] {
  if (frame.request?.subtype !== 'can_use_tool') {
    return [raw(`control_request:${frame.request?.subtype ?? 'unknown'}`, frame)]
  }
  return [
    {
      kind: 'approval_request',
      requestId: frame.request_id ?? '',
      approvalKind: approvalKindForTool(String(frame.request.tool_name ?? '')),
      detail: frame.request,
      subject: approvalSubjectOf(frame.request, ctx.workspace),
    },
  ]
}

/**
 * `stream_event` 帧（`--include-partial-messages` 才会出现）。
 *
 * 本适配器**不开启**该 flag（冻结启动参数里没有它），这里是防御性映射：真收到部分消息帧时，
 * 文本与思考增量照常进统一流，而不是掉进 `raw` 让用户看不到。
 */
function mapStreamEvent(frame: ClaudeFrame): ExecutorEventDraft[] {
  const event = frame.event
  if (event?.type === 'content_block_delta') {
    const delta = event.delta
    if (delta?.type === 'text_delta') return [{ kind: 'text', delta: delta.text ?? '' }]
    if (delta?.type === 'thinking_delta') return [{ kind: 'thinking', delta: delta.thinking ?? '' }]
    return [raw(`stream_event:${delta?.type ?? 'delta'}`, frame)]
  }
  const block = event?.content_block
  if (event?.type === 'content_block_start' && block?.type === 'tool_use') {
    return [{ kind: 'tool_use', callId: block.id ?? '', name: block.name ?? '', input: block.input ?? {} }]
  }
  return [raw(`stream_event:${event?.type ?? 'unknown'}`, frame)]
}

/**
 * 把一帧映射为 0..n 个统一事件。
 *
 * `system:init` 不产生事件：它携带的 `session_id` 由会话层读取（`sessionRef` 的唯一来源），
 * `ready` 状态由 `initialize` 控制帧的应答驱动，两处都发会让状态序列出现重复。
 */
/** 映射需要的本轮上下文（由会话层持有，见 `frames.ts`）。 */
/** 本轮最后一条主线 assistant 帧的用量（子代理帧不算：那是它自己的上下文）。 */
export interface LastAssistantUsage {
  readonly usage: ClaudeUsage
  readonly model?: string
}

export interface MapContext {
  /** 本轮收到过 `rate_limit_event` 且 `status = rejected`。 */
  readonly rateLimitRejected?: boolean
  /** F014 T007：该事件的 `resetsAt`（秒）与 `rateLimitType`。 */
  readonly rateLimitResetsAt?: number
  readonly rateLimitType?: string
  /** F014-CODE-001：上下文占用取自它。 */
  readonly lastAssistant?: LastAssistantUsage
  /** 解析原文钟点用的时钟（测试注入；缺省 `Date.now`）。 */
  readonly now?: () => number
  /** 本进程的工作目录（F018：审批摘要的 cwd）；缺省时摘要报 `cwd_source: 'unknown'`。 */
  readonly workspace?: string
}

/**
 * CLI 的额度报错原文（2.1.x：「You've hit your session limit · resets …」，另有 usage / monthly spend / fast / 无修饰的 limit）。
 * 只在结构化事件缺席时兜底。
 */
/** 整个账户的窗口（F014 design §5「观测窗口」范围）；其余类型只关乎本次组合。 */
const ACCOUNT_LIMIT_TYPES = new Set(['five_hour', 'seven_day'])

/**
 * F014 T007：额度失败的重置时刻与范围。优先本轮 rejected 事件（`resetsAt` 为秒）；没有时解析原文「resets <钟点> (<IANA 时区>)」，
 * 无时区取本机；都没有就不给（不估算）。
 */
function limitResetOf(ctx: MapContext, text: string | undefined): { resetsAt?: number; limitScope?: 'account' } {
  if (ctx.rateLimitResetsAt !== undefined) {
    return { resetsAt: ctx.rateLimitResetsAt * 1000, ...(ctx.rateLimitType !== undefined && ACCOUNT_LIMIT_TYPES.has(ctx.rateLimitType) ? { limitScope: 'account' } : {}) }
  }
  const m = text === undefined ? null : /\bresets\s+([0-9: ]+\s*[ap]\.?m\.?|\d{1,2}:\d{2})(?:\s*\(([A-Za-z_]+\/[A-Za-z_/+-]+)\))?/i.exec(text)
  const clock = m === null ? undefined : parseClockText(m[1] ?? '')
  const resetsAt = clock === undefined ? undefined : nextWallClock(clock, (ctx.now ?? Date.now)(), m?.[2])
  return resetsAt === undefined ? {} : { resetsAt }
}

export function isLimitText(text: string | undefined): boolean {
  return text !== undefined && /\bhit your (?:[a-z]+ )*limit\b/i.test(text)
}

export function mapClaudeFrame(frame: ClaudeFrame, ctx: MapContext = {}): ExecutorEventDraft[] {
  switch (frame.type) {
    case 'assistant':
      return mapAssistant(frame)
    case 'user':
      return mapUser(frame)
    case 'result':
      return mapResult(frame, ctx)
    case 'control_request':
      return mapControlRequest(frame, ctx)
    case 'stream_event':
      return mapStreamEvent(frame)
    case 'system':
      return frame.subtype === 'init' ? [] : [raw(`system:${frame.subtype ?? 'unknown'}`, frame)]
    case undefined:
      return [raw('unknown', frame)]
    default:
      return [raw(frame.type, frame)]
  }
}
