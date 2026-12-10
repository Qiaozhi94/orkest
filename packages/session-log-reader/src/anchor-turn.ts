/**
 * F018 T026 — 从会话日志读一次执行的工具调用与结果（纯函数；design §4「Event / Trace Contract」）。
 * F016 T012：自 core-service `approval-trace-log.ts` 移入本库包（无 apply），Core 的审批记录与 Evidence 的命令核对共用一份；
 * 每条调用另带 `tool/result` 的正文 `resultText`（命令核对按执行器解析退出码，F016 DQ-001——三类结果不足以判成败）。
 *
 * - **只看本执行的锚点轮**：`user/message.source.rpcId = executionId` 之后的第一个 `turn/start` 那一轮（与 answer.ts
 *   同一定位口径，静默失效 #10）；不按轮次序号推断，也不取进程内的事件回放。
 * - 调用取 `tool/call`（`callId` / `name` / `arguments` 原始 JSON 串）；结果取 `tool/result`：V4（dsh 0.2.1 起，读盘时历史日志也
 *   迁成 V4）是 `role:'tool'` 的消息，`toolCallId` 与 `isError` 在消息上、内容块直接是文本；V3 是 `tool-result` 块（错误标志在块上），
 *   仍按原口径识别，两处错误标志任一为 true 即算有错。
 * - 结果分三类（读时只看落盘的错误标志与补写标记）：无错误 → `executed`；有错误 → `unsuccessful`；
 *   关轮补写（正文全等 `UNRETURNED_TOOL_RESULT_TEXT`）、上游崩溃修复补写（`data.error.code` 为 `TOOL_OUTCOME_UNKNOWN` /
 *   `TOOL_NOT_STARTED`；0.2.1 的消息 id 前缀随原因变成 `<cause>-tool-result-`，旧的 `interrupted-tool-result-` 前缀照认）
 *   或根本没有结果 → `unknown`。F018 之前的会话映射按关轮原因写过四种补写正文（都带错误标志），同样读作 `unknown`
 *   ——常量只能新增识别口径，不能让历史日志里的补写结果被误判为「未成功」。
 * - 入参补充（`tool_input`）落在该调用 `tool/result` 的 `data.meta[TOOL_INPUT_META_KEY]`，存在即用它补齐入参。
 */
import { TOOL_INPUT_META_KEY, UNRETURNED_TOOL_RESULT_TEXT } from '@qiaozhi/orkest-contracts'

/** 一次工具调用在日志里的事实。 */
export interface LoggedToolCall {
  readonly callId: string
  readonly name: string
  /** `tool/call.arguments` 原文（JSON 串）；缺失则无。 */
  readonly argumentsText?: string
  /** 入参补充（`tool/result.meta`）；没有则无。 */
  readonly supplement?: unknown
  readonly hasSupplement: boolean
  readonly result: 'executed' | 'unsuccessful' | 'unknown'
  /** F016：该调用第一条 `tool/result` 的正文（文本块拼接，原样）；没有结果时缺省。 */
  readonly resultText?: string
}

export interface AnchorTurnCalls {
  /** 找到了本执行的锚点 `user/message`。 */
  readonly found: boolean
  /** 日志顺序。 */
  readonly calls: readonly LoggedToolCall[]
}

/** 上游（dsh-session 的崩溃修复）补写的未返回结果的消息 id 前缀（0.1.6；0.2.1 起前缀随原因变化，改认错误码）。 */
const UPSTREAM_REPAIR_ID_PREFIX = 'interrupted-tool-result-'
/** 上游补写结果的 `data.error.code`（dsh-session `TOOL_OUTCOME_UNKNOWN` / `TOOL_NOT_STARTED`）。 */
const UPSTREAM_REPAIR_CODES: ReadonlySet<string> = new Set(['TOOL_OUTCOME_UNKNOWN', 'TOOL_NOT_STARTED'])

/** F018 之前 `executor-shared` 会话映射按关轮原因写的补写正文（带错误标志）；历史日志里仍在。 */
const LEGACY_UNRETURNED_TEXTS: ReadonlySet<string> = new Set(['执行被停止，工具未返回结果。', '成员进程已退出，工具未返回结果。', '本轮已结束，工具未返回结果。'])
const LEGACY_UNRETURNED_ERROR = /^执行出错（[^）]*），工具未返回结果。$/

interface Block { readonly type?: string; readonly text?: string; readonly toolCallId?: string; readonly isError?: boolean; readonly content?: readonly Block[] }
interface LogEvent {
  readonly type?: string
  readonly data?: {
    readonly turn?: number
    readonly source?: { readonly rpcId?: string }
    readonly callId?: string
    readonly name?: string
    readonly arguments?: unknown
    readonly message?: { readonly id?: string; readonly role?: string; readonly toolCallId?: string; readonly isError?: boolean; readonly source?: { readonly callId?: string }; readonly content?: readonly Block[] }
    readonly meta?: Record<string, unknown>
    readonly error?: { readonly code?: string }
  }
}

interface ResultFact { readonly text: string; readonly isError: boolean; readonly repaired: boolean }

function isUnreturned(r: ResultFact): boolean {
  if (r.repaired || r.text === UNRETURNED_TOOL_RESULT_TEXT) return true
  return r.isError && (LEGACY_UNRETURNED_TEXTS.has(r.text) || LEGACY_UNRETURNED_ERROR.test(r.text))
}

function classify(r: ResultFact | undefined): LoggedToolCall['result'] {
  if (r === undefined || isUnreturned(r)) return 'unknown'
  return r.isError ? 'unsuccessful' : 'executed'
}

/** 一条 `tool/result` → 按调用 id 的结果事实（一条消息理论上可带多个结果块）。 */
function resultsOf(e: LogEvent): { callId: string; fact: ResultFact }[] {
  const message = e.data?.message
  const code = e.data?.error?.code
  const repaired = (typeof message?.id === 'string' && message.id.startsWith(UPSTREAM_REPAIR_ID_PREFIX)) || (typeof code === 'string' && UPSTREAM_REPAIR_CODES.has(code))
  const textOf = (blocks: readonly Block[] | undefined): string => (blocks ?? []).filter(c => c.type === 'text' && typeof c.text === 'string').map(c => c.text).join('')
  if (message?.role === 'tool') {
    // V4：一条消息就是一个调用的结果。
    const callId = message.toolCallId ?? message.source?.callId
    return typeof callId === 'string' ? [{ callId, fact: { text: textOf(message.content), isError: message.isError === true, repaired } }] : []
  }
  const out: { callId: string; fact: ResultFact }[] = []
  for (const block of message?.content ?? []) {
    if (block.type !== 'tool-result') continue
    const callId = block.toolCallId ?? message?.source?.callId
    if (typeof callId !== 'string') continue
    const text = textOf(block.content)
    out.push({ callId, fact: { text, isError: block.isError === true || message?.isError === true, repaired } })
  }
  return out
}

/** 本执行锚点轮里的工具调用（日志顺序；同一 callId 只记第一次声明、第一条结果）。 */
export function anchorTurnCalls(events: readonly unknown[], executionId: string): AnchorTurnCalls {
  const list = events as readonly LogEvent[]
  const anchor = list.findIndex(e => e?.type === 'user/message' && e.data?.source?.rpcId === executionId)
  if (anchor < 0) return { found: false, calls: [] }
  const start = list.findIndex((e, i) => i > anchor && e?.type === 'turn/start')
  if (start < 0) return { found: true, calls: [] }
  const turn = list[start]?.data?.turn
  const order: { callId: string; name: string; argumentsText?: string }[] = []
  const results = new Map<string, ResultFact>()
  const supplements = new Map<string, unknown>()
  for (let i = start + 1; i < list.length; i++) {
    const e = list[i]
    if (e === undefined) continue
    if (e.type === 'turn/start') break
    if (e.data === undefined || e.data.turn !== turn) continue
    if (e.type === 'tool/call' && typeof e.data.callId === 'string' && !order.some(c => c.callId === e.data?.callId)) {
      order.push({ callId: e.data.callId, name: typeof e.data.name === 'string' ? e.data.name : '', ...(typeof e.data.arguments === 'string' ? { argumentsText: e.data.arguments } : {}) })
    }
    if (e.type === 'tool/result') {
      for (const { callId, fact } of resultsOf(e)) {
        if (!results.has(callId)) results.set(callId, fact)
        const meta = e.data.meta
        if (meta !== undefined && Object.hasOwn(meta, TOOL_INPUT_META_KEY) && !supplements.has(callId)) supplements.set(callId, meta[TOOL_INPUT_META_KEY])
      }
    }
    if (e.type === 'turn/end') break
  }
  return {
    found: true,
    calls: order.map(c => ({
      ...c,
      ...(supplements.has(c.callId) ? { supplement: supplements.get(c.callId) } : {}),
      hasSupplement: supplements.has(c.callId),
      result: classify(results.get(c.callId)),
      ...(results.has(c.callId) ? { resultText: results.get(c.callId)?.text } : {}),
    })),
  }
}
