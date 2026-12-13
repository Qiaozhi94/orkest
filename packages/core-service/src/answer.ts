/**
 * T022 — 经 ExecutionRef 从 dsh session 日志只读重建完整回答（spec FR-005 / DR-005 / IR-004 / NFR-006；
 * design §4「完整回答投影的读取与定位」，T034 探针实测）。
 *
 * - **定位只按锚点**：找 `user/message.source.rpcId = executionId`，取它之后的第一个 `turn/start` 那一轮。
 *   不按轮次序号推断——经 dsh Chat 的投递、接管后 CLI 自开的轮次都会让序号偏移（静默失效清单第 10 条）。
 * - **不复制正本**：每次从日志读，Core storage 只存 `answer_digest`；正本不可达返回 typed unavailable，
 *   不以摘要冒充正文。
 * - 在飞正文不在日志里（映射器把 text delta 攒到工具调用或轮次结束才落盘）：执行仍在进行时返回
 *   `in_progress`，由事件流呈现；轮次已不在进行却没有 `turn/end`，或被接管补闭合（reason interrupted）
 *   → `interrupted`（「本轮中断，未留下完整回答」）。
 * - `locateAnchorTurn` 是纯函数，启动对账（T019）用同一个判定。
 */
import { TERMINAL_OBSERVED_STATES } from '@qiaozhi/orkest-core-domain'
import type { ExecutionRef, ObservedState } from '@qiaozhi/orkest-core-domain'
import type { CoreStore } from '@qiaozhi/orkest-core-storage'
import { HOST_TOOL_MCP_PREFIX, stripTrailingHandoffBlock } from '@qiaozhi/orkest-contracts'

import { blockedToolDetail } from './binding-transition.ts'
import { HANDOFF_TOOL } from './handoff-intake.ts'

export interface AnchorTurn {
  readonly found: boolean
  /** 锚点轮次的结束方式；`missing` = 没有 turn/end（在飞中崩溃或尚未结束）。 */
  readonly end?: 'completed' | 'error' | 'stopped' | 'interrupted' | 'missing'
  readonly errorCode?: string
  readonly errorDetail?: string
  /** 最后一次**工作**工具调用之后的文本：Room 展示的「最终回答」（宿主工具如 handoff、工具加载如 ToolSearch 不算，见 isWorkToolCall）。 */
  readonly finalText: string
  /** 本轮全部文本块。 */
  readonly fullText: string
  /** 本轮第一条 assistant 消息的 `source.model`（F008 FR-009 / D2）；本轮没有 assistant 消息即缺省。 */
  readonly model?: string
}

/**
 * 本轮实际模型与会话开始时的模型（F008 FR-009 / 开发期决策 D2，边界契约、不落盘）：都取自会话日志里 assistant 消息的
 * `source.model`——`model` 是锚点轮次的第一条，`sessionModel` 是该会话日志的第一条（换会话后跟着新会话走）。读不到即缺省；
 * 两者都有且不同，Room 在该轮结算后注明「本轮使用 <模型>（与会话开始时不同）」。
 */
export interface AnswerModels {
  readonly model?: string
  readonly sessionModel?: string
}

export type ExecutionAnswer =
  | ({ readonly kind: 'complete'; readonly text: string; /** F040 T032：文本通道里成员给了交接块但不合格（含不在末尾），未采纳的原因。 */ readonly handoffBlockRejected?: string } & AnswerModels)
  | ({ readonly kind: 'stopped'; readonly partial: string } & AnswerModels)
  | ({ readonly kind: 'failed'; readonly code: string; readonly partial: string; readonly detail?: string } & AnswerModels)
  | { readonly kind: 'in_progress' }
  | { readonly kind: 'interrupted' }
  | { readonly kind: 'unavailable'; readonly reason: string }

interface LogEvent {
  readonly type?: string
  readonly data?: {
    readonly turn?: number
    readonly source?: { readonly rpcId?: string }
    readonly reason?: { readonly kind?: string; readonly reason?: { readonly kind?: string }; readonly error?: { readonly code?: string; readonly message?: string } }
    readonly name?: string
    readonly message?: { readonly source?: { readonly model?: unknown }; readonly content?: readonly { readonly type?: string; readonly text?: string; readonly toolName?: string; readonly name?: string }[] }
  }
}

function endOf(reason: NonNullable<LogEvent['data']>['reason']): Pick<AnchorTurn, 'end' | 'errorCode' | 'errorDetail'> {
  switch (reason?.kind) {
    case 'completed': return { end: 'completed' }
    case 'error': {
      const errorDetail = blockedToolDetail(reason.error?.message)
      return { end: 'error', ...(reason.error?.code === undefined ? {} : { errorCode: reason.error.code }), ...(errorDetail === undefined ? {} : { errorDetail }) }
    }
    // 映射器：用户停止 → aborted/user；CLI 进程退出 → aborted/disposed（运行时记 failed(process_exit)，对账同口径）。
    case 'aborted': return reason.reason?.kind === 'user' ? { end: 'stopped' } : { end: 'error', errorCode: 'process_exit' }
    default: return { end: 'interrupted' } // 接管补闭合（reason interrupted）及未知原因：不假装正常结束
  }
}

/** Core 登记的宿主工具名（不带执行器前缀）。 */
const HOST_TOOL_NAMES: ReadonlySet<string> = new Set([HANDOFF_TOOL.name])
/** 各执行器给宿主工具加的名字前缀：Claude / zcode 的 MCP 前缀、OpenCode 的 `orkest_`；Codex 动态工具不加前缀。 */
const HOST_TOOL_PREFIXES = [HOST_TOOL_MCP_PREFIX, 'orkest_'] as const

/**
 * 是否宿主工具调用。`handoff` 是协作记账、不是工作步骤：成员常在写完回答后调它再补一句「已提交」，
 * 把它当工作工具会让「最后一次工具调用之后的文本」只剩那一句，长回答从 Room 消失。
 */
function isHostToolCall(name: unknown): boolean {
  if (typeof name !== 'string') return false
  const bare = HOST_TOOL_PREFIXES.reduce((n, prefix) => (n.startsWith(prefix) ? n.slice(prefix.length) : n), name)
  return HOST_TOOL_NAMES.has(bare)
}

/**
 * 只加载工具、不干活的元工具（BUG-20261006001）：Claude 的 MCP 工具是延迟加载的，成员写完正文后要先 `ToolSearch` 取 handoff 的
 * schema 才能调用它。把它当工作步骤会清掉其前的正文，Room 只剩 handoff 之后那句收尾。之后真调了工作工具，照旧由那次调用截断。
 */
const TOOL_LOADER_NAMES: ReadonlySet<string> = new Set(['ToolSearch'])

/** 是否工作工具调用：宿主工具与工具加载都不算，「最终回答」只在工作工具调用处截断。 */
export function isWorkToolCall(name: unknown): boolean {
  return !isHostToolCall(name) && !(typeof name === 'string' && TOOL_LOADER_NAMES.has(name))
}

export function locateAnchorTurn(events: readonly unknown[], executionId: string): AnchorTurn {
  const list = events as readonly LogEvent[]
  const anchor = list.findIndex(e => e?.type === 'user/message' && e.data?.source?.rpcId === executionId)
  if (anchor < 0) return { found: false, finalText: '', fullText: '' }
  const start = list.findIndex((e, i) => i > anchor && e?.type === 'turn/start')
  if (start < 0) return { found: true, end: 'missing', finalText: '', fullText: '' }
  const turn = list[start]?.data?.turn
  const all: string[] = []
  let final: string[] = []
  let ending: Pick<AnchorTurn, 'end' | 'errorCode' | 'errorDetail'> = { end: 'missing' }
  let model: string | undefined
  for (let i = start + 1; i < list.length; i++) {
    const e = list[i]
    if (e === undefined) continue
    if (e.type === 'turn/start') break
    const data = e.data
    if (data === undefined || data.turn !== turn) continue
    if (e.type === 'tool/call' && isWorkToolCall(data.name)) final = []
    if (e.type === 'assistant/message') {
      model ??= modelOf(e)
      for (const block of data.message?.content ?? []) {
        if (block.type === 'text' && block.text !== undefined) { all.push(block.text); final.push(block.text) }
        if (block.type === 'tool-call' && isWorkToolCall(block.toolName ?? block.name)) final = []
      }
    }
    if (e.type === 'turn/end') { ending = endOf(data.reason); break }
  }
  return { found: true, ...ending, finalText: final.join(''), fullText: all.join(''), ...(model === undefined ? {} : { model }) }
}

function modelOf(e: LogEvent): string | undefined {
  const model = e.data?.message?.source?.model
  return typeof model === 'string' && model.length > 0 ? model : undefined
}

/** 会话日志里第一条 assistant 消息的 `source.model`（「会话开始时」的模型）。 */
export function sessionModelOf(events: readonly unknown[]): string | undefined {
  for (const e of events as readonly LogEvent[]) {
    if (e?.type !== 'assistant/message') continue
    const model = modelOf(e)
    if (model !== undefined) return model
  }
  return undefined
}

export interface AnswerDeps {
  readonly store: Pick<CoreStore, 'get'>
  /** 只读打开会话日志并返回全部事件（生产：`sessionPersistence.open(id, 'read')`，不占写所有权）。 */
  readonly readSessionEvents: (sessionId: string) => Promise<readonly unknown[]>
}

/**
 * F040 FR-011 / T032 / CODE-006：文本通道（OpenCode 2.x）的完整回答——**只依据适配器的结论**（ExecutionRef.handoff_block_verdict），
 * 不对正文重判（适配器按 messageId / 工具调用断段，这里的回答跨消息拼接，口径不同）：accepted 且末尾确有合格块才剔除；
 * rejected 原文照常、带上未采纳原因（Room 在回答下方写一行）；none / 没有结论 → 原样。会话日志不改。
 */
function textBlockAnswer(text: string, exec: Pick<ExecutionRef, 'host_tools_channel' | 'handoff_block_verdict' | 'handoff_block_reason'>): { readonly text: string; readonly handoffBlockRejected?: string } {
  if (exec.host_tools_channel !== 'text_block') return { text }
  if (exec.handoff_block_verdict === 'accepted') return { text: stripTrailingHandoffBlock(text, HANDOFF_TOOL.inputSchema) }
  if (exec.handoff_block_verdict === 'rejected' && exec.handoff_block_reason !== undefined) return { text, handoffBlockRejected: exec.handoff_block_reason }
  return { text }
}

export async function readExecutionAnswer(deps: AnswerDeps, executionId: string): Promise<ExecutionAnswer> {
  const exec = deps.store.get('executions', executionId)
  if (exec === undefined) return { kind: 'unavailable', reason: '执行引用不存在' }
  let events: readonly unknown[]
  try {
    events = await deps.readSessionEvents(exec.executor_session_id)
  } catch (error) {
    return { kind: 'unavailable', reason: `会话日志不可读：${error instanceof Error ? error.message : String(error)}` }
  }
  const turn = locateAnchorTurn(events, executionId)
  const active = !(TERMINAL_OBSERVED_STATES as readonly ObservedState[]).includes(exec.observed_state) && exec.observed_state !== 'unknown'
  if (!turn.found) return active ? { kind: 'in_progress' } : { kind: 'unavailable', reason: '会话日志里找不到本次执行的锚点' }
  const sessionModel = sessionModelOf(events)
  const models: AnswerModels = { ...(turn.model === undefined ? {} : { model: turn.model }), ...(sessionModel === undefined ? {} : { sessionModel }) }
  switch (turn.end) {
    case 'completed': return { kind: 'complete', ...textBlockAnswer(turn.finalText, exec), ...models }
    case 'stopped': return { kind: 'stopped', partial: turn.fullText, ...models }
    case 'error': return { kind: 'failed', code: turn.errorCode ?? 'protocol', partial: turn.fullText, ...(turn.errorDetail === undefined ? {} : { detail: turn.errorDetail }), ...models }
    default: return active && turn.end === 'missing' ? { kind: 'in_progress' } : { kind: 'interrupted' }
  }
}
