/**
 * zcode `session/event` → `ExecutorEvent`（F008 FR-004 / design §4「Event / Trace Contract」）。
 *
 * - `model.streaming`：`reasoning_delta` / `text_delta` → 思考 / 文本；`tool_input_start` / `tool_call` 进 raw，
 *   但用于隔离核验（工具名为 `ReadSessionContext` 即失败，它在工具执行前到达）并缓存完整入参（`tool_call` 带 `input`）。
 * - `tool.updated{scheduled}` → `tool_use`；入参被省略（`inputOmitted` / `inputRef`）时先用 `tool_call` 缓存的入参，
 *   没有就交给会话按 `toolCallId` 从 `session/read` 补取（门前探针 Q13），补取失败才标注「入参未提供」，不显示空对象。
 * - `tool.updated{result}` → `tool_result`，终态按 `result.success`：true → completed、false → failed、非布尔不填（#28）；
 *   `tool.updated{error}`（运行时把 ToolCallError 归为失败，如读不存在的文件）→ `tool_result{failed}`，输出是 `error` 对象；
 *   Bash 非零退出码是 `result{success: true}`，不走这条；
 *   轮次结束仍无结果的调用由共享映射以 `UNRETURNED_TOOL_RESULT_TEXT` 补写，这里不重复补。
 * - `turn.completed{usage}` → `turn_completed`；`turn.failed` → `error`（分类见 `failures.ts`）。二者是轮次结束的唯一依据。
 * - 其余一律 raw（原生 `type` 作 `sourceType`），映射不丢信息。
 */

import { toolInputUnavailable } from '@qiaozhi/orkest-contracts'
import type { ApprovalKind, ExecutorEventDraft, TokenUsage } from '@qiaozhi/orkest-contracts'

import { isolationBreachOf } from './isolation.ts'

/** `session/event` 通知的载荷（只声明用到的字段）。 */
export interface ZcodeSessionEvent {
  readonly type: string
  readonly seq?: number
  readonly sessionId?: string
  readonly turnId?: string
  readonly payload?: Record<string, unknown>
}

/** 入参缺省时的标注（不显示空对象）。 */
export const INPUT_UNAVAILABLE = toolInputUnavailable('zcode 未提供该工具调用的入参（补取失败）')

/** 一条事件的映射结论：给出的事件 + 会话需要处理的信号。 */
export interface MappedEvent {
  readonly drafts: readonly ExecutorEventDraft[]
  /** 隔离失效（`protocol` 并结束进程组）。 */
  readonly breach?: string
  /** 入参被省略且无缓存：会话补取后调用 {@link ZcodeEventMapper.declare}，再发 {@link MappedEvent.afterInput}。 */
  readonly needsInput?: { readonly callId: string; readonly name: string }
  /** 须在补取声明之后发出的事件（结果先于 scheduled 到达时的 `tool_result`）。 */
  readonly afterInput?: readonly ExecutorEventDraft[]
  /** 轮次结束（`turn.completed` / `turn.failed`）。 */
  readonly turnEnd?: 'completed' | 'failed'
  /** 本轮主模型（`role: main` 的 `modelRef`），会话据此记录实际模型（FR-009）。 */
  readonly mainModel?: string
}

/** 工具名 → 统一审批种类（zcode 的审批按工具名 + riskLevel 给出）。 */
export function approvalKindOf(toolName: unknown): ApprovalKind {
  switch (toolName) {
    case 'Bash':
    case 'Shell':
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

/** 轮次用量：只取三个字段（缓存读、思考等进 raw，不进统一用量）。 */
export function usageOf(usage: unknown): TokenUsage | undefined {
  if (typeof usage !== 'object' || usage === null) return undefined
  const u = usage as Record<string, unknown>
  const out: TokenUsage = {}
  for (const key of ['inputTokens', 'outputTokens', 'totalTokens'] as const) {
    const value = u[key]
    if (typeof value === 'number' && Number.isFinite(value)) out[key] = value
  }
  return Object.keys(out).length > 0 ? out : undefined
}

/** `modelRef` / `model` 对象 → `<provider>/<model>`；不是对象返回 undefined。 */
export function modelNameOf(ref: unknown): string | undefined {
  if (typeof ref !== 'object' || ref === null) return undefined
  const r = ref as { modelId?: unknown; providerId?: unknown }
  if (typeof r.modelId !== 'string' || r.modelId.length === 0) return undefined
  return typeof r.providerId === 'string' && r.providerId.length > 0 ? `${r.providerId}/${r.modelId}` : r.modelId
}

interface ToolEntry {
  name?: string
  input?: unknown
  declared: boolean
  terminal: boolean
  /** 已按「入参未提供」声明（之后入参晚到即补充一次）。 */
  unavailable?: boolean
}

/** 一个会话的映射器（有状态：工具账本与入参缓存）。 */
export class ZcodeEventMapper {
  readonly #tools = new Map<string, ToolEntry>()

  map(event: ZcodeSessionEvent): MappedEvent {
    const payload = event.payload ?? {}
    switch (event.type) {
      case 'model.streaming':
        return this.#streaming(event, payload)
      case 'tool.updated':
        return this.#tool(event, payload)
      case 'turn.completed': {
        const usage = usageOf(payload['usage'])
        return { drafts: [rawOf(event), { kind: 'turn_completed', ...(usage === undefined ? {} : { usage }) }], turnEnd: 'completed' }
      }
      case 'turn.failed':
        return { drafts: [rawOf(event)], turnEnd: 'failed' }
      case 'session.updated': {
        const model = payload['model']
        const role = typeof model === 'object' && model !== null ? (model as { role?: unknown }).role : undefined
        const mainModel = role === 'main' ? modelNameOf(model) : undefined
        return { drafts: [rawOf(event)], ...(mainModel === undefined ? {} : { mainModel }) }
      }
      default:
        return { drafts: [rawOf(event)] }
    }
  }

  /** 补取完成（或失败）后发出 `tool_use`。 */
  declare(callId: string, name: string, input: unknown): ExecutorEventDraft {
    const entry = this.#entry(callId)
    entry.declared = true
    entry.name ??= name
    if (input !== undefined) entry.input = input
    else entry.unavailable = true
    return { kind: 'tool_use', callId, name, input: input ?? INPUT_UNAVAILABLE }
  }

  /** 工具名（审批请求补摘要用）。 */
  toolNameOf(callId: string): string | undefined {
    return this.#tools.get(callId)?.name
  }

  /** 已缓存的完整入参。 */
  inputOf(callId: string): unknown {
    return this.#tools.get(callId)?.input
  }

  #streaming(event: ZcodeSessionEvent, payload: Record<string, unknown>): MappedEvent {
    const kind = payload['kind']
    const delta = typeof payload['delta'] === 'string' ? payload['delta'] : ''
    if (kind === 'reasoning_delta') return { drafts: delta.length > 0 ? [{ kind: 'thinking', delta }] : [] }
    if (kind === 'text_delta') return { drafts: delta.length > 0 ? [{ kind: 'text', delta }] : [] }
    if (kind === 'tool_input_start' || kind === 'tool_call') {
      const callId = typeof payload['toolCallId'] === 'string' ? payload['toolCallId'] : undefined
      const drafts: ExecutorEventDraft[] = [rawOf(event)]
      if (callId !== undefined) {
        const entry = this.#entry(callId)
        if (typeof payload['toolName'] === 'string') entry.name ??= payload['toolName']
        if (kind === 'tool_call' && isPresent(payload['input'])) {
          entry.input = payload['input']
          // 已按「入参未提供」声明、入参才晚到（补取失败之后）：补充一次（#28 落 tool/result 的 meta；晚于结果的不落盘）。
          if (entry.unavailable === true && !entry.terminal) { entry.unavailable = false; drafts.push({ kind: 'tool_input', callId, input: payload['input'] }) }
        }
      }
      const breach = isolationBreachOf(payload['toolName'])
      return { drafts, ...(breach === undefined ? {} : { breach }) }
    }
    return { drafts: [rawOf(event)] }
  }

  #tool(event: ZcodeSessionEvent, payload: Record<string, unknown>): MappedEvent {
    const breach = isolationBreachOf(payload['toolName'])
    const callId = typeof payload['toolCallId'] === 'string' ? payload['toolCallId'] : undefined
    const kind = payload['kind']
    if (callId === undefined || (kind !== 'scheduled' && kind !== 'result' && kind !== 'error')) return { drafts: [rawOf(event)], ...(breach === undefined ? {} : { breach }) }
    const entry = this.#entry(callId)
    if (typeof payload['toolName'] === 'string') entry.name ??= payload['toolName']
    if (kind === 'scheduled') {
      if (entry.declared) return { drafts: [rawOf(event)], ...(breach === undefined ? {} : { breach }) }
      if (isPresent(payload['input'])) entry.input = payload['input']
      const name = entry.name ?? 'tool'
      if (entry.input === undefined) return { drafts: [], needsInput: { callId, name }, ...(breach === undefined ? {} : { breach }) }
      return { drafts: [this.declare(callId, name, entry.input)], ...(breach === undefined ? {} : { breach }) }
    }
    if (entry.terminal) return { drafts: [rawOf(event)] }
    entry.terminal = true
    const result = kind === 'error' ? payload['error'] : payload['result']
    const success = kind === 'error' ? false : typeof result === 'object' && result !== null ? (result as { success?: unknown }).success : undefined
    const drafts: ExecutorEventDraft[] = []
    const settled: ExecutorEventDraft = { kind: 'tool_result', callId, output: result ?? {}, ...(success === true ? { status: 'completed' as const } : success === false ? { status: 'failed' as const } : {}) }
    // 结果先于 scheduled 到达（异常顺序）：先补一条声明，共享映射才认得这次调用；没有缓存入参就先补取（不直接标注）。
    if (!entry.declared && entry.input === undefined) return { drafts, needsInput: { callId, name: entry.name ?? 'tool' }, afterInput: [settled], ...(breach === undefined ? {} : { breach }) }
    if (!entry.declared) drafts.push(this.declare(callId, entry.name ?? 'tool', entry.input))
    drafts.push(settled)
    return { drafts, ...(breach === undefined ? {} : { breach }) }
  }

  #entry(callId: string): ToolEntry {
    let entry = this.#tools.get(callId)
    if (entry === undefined) {
      entry = { declared: false, terminal: false }
      this.#tools.set(callId, entry)
    }
    return entry
  }
}

/** 在 `session/read` / `session/messages` 的回执里按 `toolCallId` 找完整入参（`callId` / `callID` + `state.input`，门前探针 Q13）。 */
export function findToolInput(value: unknown, callId: string, depth = 0): unknown {
  if (depth > 12 || typeof value !== 'object' || value === null) return undefined
  if (Array.isArray(value)) {
    for (const item of value) {
      const hit = findToolInput(item, callId, depth + 1)
      if (hit !== undefined) return hit
    }
    return undefined
  }
  const record = value as Record<string, unknown>
  if (record['callId'] === callId || record['callID'] === callId || record['toolCallId'] === callId) {
    const state = record['state']
    const input = typeof state === 'object' && state !== null ? (state as { input?: unknown }).input : record['input']
    if (isPresent(input)) return input
  }
  for (const child of Object.values(record)) {
    const hit = findToolInput(child, callId, depth + 1)
    if (hit !== undefined) return hit
  }
  return undefined
}

function isPresent(input: unknown): boolean {
  return input !== undefined && input !== null && !(typeof input === 'object' && !Array.isArray(input) && Object.keys(input).length === 0)
}

function rawOf(event: ZcodeSessionEvent): ExecutorEventDraft {
  return { kind: 'raw', sourceType: event.type, payload: event.payload ?? {} }
}
