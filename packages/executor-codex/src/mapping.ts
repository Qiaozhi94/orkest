/**
 * codex app-server 原生帧 → 统一 `ExecutorEvent` 的映射（FR-002 / FR-004、T016 / T018）。
 *
 * 映射表（实测形状：codex-cli 0.154.0 的 `generate-json-schema` + F001 入库 fixture）：
 *
 * | 原生 | 统一事件 |
 * |---|---|
 * | `turn/started` | `status(running)` |
 * | `turn/completed`（status=interrupted/cancelled…） | `turn_completed` + `status(stopped)` |
 * | `turn/completed`（其它） | `turn_completed` + `status(idle)` |
 * | `item/agentMessage/delta` | `text(delta)` |
 * | `item/reasoning/textDelta` / `summaryTextDelta` | `thinking(delta)` |
 * | `item/started` / `item/completed`（工具项） | `tool_use` / `tool_result`（带 item 终态 `status`，F018） |
 * | `item/completed` agentMessage / reasoning（无 delta） | `text` / `thinking`（全文兜底） |
 * | `thread/tokenUsage/updated` | 记用量 + `raw` |
 * | `error` | `error(code=codexErrorInfo, message)` |
 * | `item/tool/requestUserInput`（服务端请求） | `input_request`（契约第十种 kind） |
 * | `item/…/requestApproval`（服务端请求） | `approval_request`（带调用摘要 `subject`，F018） |
 * | 其它 | `raw(sourceType)` —— 兜底，不是「把原生帧塞进 raw 了事」的通道 |
 */

import type {
  ContextUsage,
  ExecutorEventDraft,
  ExecutorState,
  InputOption,
  TokenUsage,
} from '@qiaozhi/orkest-contracts'

import { nextWallClock, parseClockText } from '@qiaozhi/orkest-contracts'

import { approvalKindFor, classifyServerRequest } from './approvals.ts'
import { asRecord, textOf } from './json.ts'
import { CodexMessageText } from './message-text.ts'
import { approvalSubjectFor, changedPaths, toolResultStatus } from './subject.ts'

/** 只按需读字段的宽松视图。 */
type Data = Record<string, unknown>

const ABORTED_TURN_STATUSES = new Set(['interrupted', 'cancelled', 'canceled', 'aborted'])

/** 工具项类型 → 统一流的工具名（其余类型走 `item.arguments ?? item` 的兜底）。 */
const TOOL_ITEMS = new Set([
  'commandExecution',
  'fileChange',
  'mcpToolCall',
  'dynamicToolCall',
  'collabAgentToolCall',
  'webSearch',
])

function toolName(type: string, item: Data): string {
  switch (type) {
    case 'commandExecution':
      return 'exec_command'
    case 'fileChange':
      return 'patch_apply'
    case 'mcpToolCall':
      return `${String(item.server ?? 'mcp')}.${String(item.tool ?? 'tool')}`
    case 'webSearch':
      return 'web_search'
    default:
      return String(item.tool ?? type)
  }
}

function toolInput(type: string, item: Data): unknown {
  if (type === 'commandExecution') {
    // F016 T038（DQ-001）：只追加 actions 与 actionTypes——原生 commandActions[].command / .type（并列数组），供 Evidence 命令核对；
    // command / cwd 原样（F018 审批摘要不受影响）。帧里没有 commandActions 就都不写。
    // F016-CODE-006（codex 0.162 实测）：已知类型（read / search / listFiles）的 command 是有损摘要（去掉 `cd x &&`、`|| true`、管道尾段），
    // 只有单个 unknown 照录原文——核对靠类型区分，所以类型必须一起记；缺类型记空串。
    const actions = Array.isArray(item.commandActions)
      ? item.commandActions.flatMap(a => {
        const r = asRecord(a)
        return typeof r.command === 'string' ? [{ command: r.command, type: typeof r.type === 'string' ? r.type : '' }] : []
      })
      : []
    return {
      command: item.command,
      cwd: item.cwd,
      ...(actions.length === 0 ? {} : { actions: actions.map(a => a.command), actionTypes: actions.map(a => a.type) }),
    }
  }
  if (type === 'fileChange') return { changes: item.changes }
  return item.arguments ?? item
}

function toolOutput(type: string, item: Data): unknown {
  if (type === 'commandExecution') {
    return { aggregatedOutput: item.aggregatedOutput, exitCode: item.exitCode, status: item.status }
  }
  if (type === 'fileChange') return { status: item.status, changes: item.changes }
  return { result: item.result, error: item.error, status: item.status }
}

/**
 * 额度类 `codexErrorInfo`（`codex app-server generate-ts` 0.160.0 的 `CodexErrorInfo`）→ 失败分类 `rate_limited`（BUG-20261004008）：
 * 原值不在失败分类里，会被 Core 落成 protocol（「执行器协议错误」）。`sessionBudgetExceeded` 是会话预算、不是账户额度，不并入。
 */
const QUOTA_ERROR_INFO = new Set(['usageLimitExceeded', 'rateLimitExceeded'])

/** 错误分类：`error.codexErrorInfo` 可能是字符串，也可能是带 tag 的对象。 */
function errorCodeOf(error: Data): string {
  const info = error.codexErrorInfo
  if (typeof info === 'string' && QUOTA_ERROR_INFO.has(info)) return 'rate_limited'
  if (typeof info === 'string' && info.length > 0) return info
  if (typeof info === 'object' && info !== null) {
    const shaped = asRecord(info)
    const tag = shaped.type ?? shaped.kind ?? Object.keys(shaped)[0]
    if (typeof tag === 'string' && tag.length > 0) return tag
  }
  return 'codex_error'
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const TRY_AGAIN = /try again (?:at|on)\s+(?:([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s*(?:\d{4}\s*)?(?:at\s+)?)?(\d{1,2}(?::\d{2}){0,2}\s*[ap]\.?\s*m\.?)/i

/** F014 T008：「try again at 5:44 PM」/「try again on Nov 3rd, 2026 9:30 AM」→ 本机时区里的重置时刻；认不出为 `undefined`。 */
export function tryAgainAt(message: string, now: number): number | undefined {
  const m = TRY_AGAIN.exec(message)
  if (m === null) return undefined
  const clock = parseClockText(m[3] ?? '')
  if (clock === undefined) return undefined
  const month = m[1] === undefined ? -1 : MONTHS.indexOf(m[1].slice(0, 3).toLowerCase())
  if (m[1] !== undefined && month < 0) return undefined
  return nextWallClock(month < 0 ? clock : { ...clock, month: month + 1, day: Number(m[2]) }, now)
}

function reasoningText(item: Data): string {
  const parts: unknown[] = []
  if (Array.isArray(item.summary)) parts.push(...item.summary)
  if (Array.isArray(item.content)) parts.push(...item.content)
  return parts.filter((part): part is string => typeof part === 'string').join('')
}

/**
 * agent 提问 → `input_request`（问句与候选项都来自原生 `questions`）。
 * @param requestId - 原生请求 id。
 * @param params - 原生参数。
 * @param answerable - 是否还能被应答；本适配器会立即自动结算，故传 false（F002-CODE-016）。
 */
export function inputRequestDraft(requestId: string, params: unknown, answerable = true): ExecutorEventDraft {
  const data = asRecord(params)
  const questions = Array.isArray(data.questions) ? data.questions.map(asRecord) : []
  const prompt =
    questions.length === 0
      ? 'codex 请求用户输入（原生请求未带问题文本）'
      : questions
          .map(question => {
            const header = textOf(question.header)
            const text = textOf(question.question) ?? String(question.id ?? '问题')
            return header === undefined ? text : `${header}：${text}`
          })
          .join('\n\n')
  const first = questions[0]
  const options: InputOption[] = Array.isArray(first?.options)
    ? first.options
        .map(asRecord)
        .map(option => {
          const id = String(option.id ?? option.label ?? '')
          return {
            id,
            label: String(option.label ?? option.id ?? ''),
            ...(textOf(option.description) === undefined ? {} : { description: textOf(option.description) as string }),
          }
        })
        .filter(option => option.id.length > 0)
    : []
  return {
    kind: 'input_request',
    requestId,
    prompt,
    ...(options.length === 0 ? {} : { options }),
    ...(answerable ? {} : { answerable: false }),
  }
}

/** 有状态的映射器：保留轮次、消息边界、增量去重和工具审批所需的证据。 */
export class CodexEventMapper {
  /** 当前活动轮次（`turn/steer` / `turn/interrupt` 的前置条件）。 */
  activeTurnId: string | undefined
  #usage: TokenUsage | undefined
  #context: ContextUsage | undefined
  #deltaItems = new Set<string>()
  readonly #messageText = new CodexMessageText()
  #endedTurns = new Set<string>()
  /** 进行中的 `fileChange` item 的文件列表（v2 的补丁审批请求不带改动，`subject.paths` 从这里取）。 */
  readonly #patchPaths = new Map<string, readonly string[]>()
  readonly #sessionId: () => string | undefined
  readonly #now: () => number

  /**
   * @param sessionId - 取 CLI 侧会话 id（thread id）；未知时事件不带 `sessionId`。
   * @param now - 解析「try again at」钟点用的时钟（F014 T008；测试注入）。
   */
  constructor(sessionId: () => string | undefined = () => undefined, now: () => number = Date.now) {
    this.#sessionId = sessionId
    this.#now = now
  }

  /** 本轮累计用量（`thread/tokenUsage/updated` 的 `last` 段）。 */
  get usage(): TokenUsage | undefined {
    return this.#usage
  }

  /** 记下轮次开始（`turn/start` 的应答与 `turn/started` 通知谁先到都算）。 */
  noteTurnStart(turnId: unknown): void {
    const id = textOf(turnId)
    if (id === undefined) return
    if (this.#endedTurns.has(id)) return
    this.activeTurnId = id
  }

  /** 一条服务端通知 → 零到多个事件。 */
  notification(method: string, params: unknown): ExecutorEventDraft[] {
    const data = asRecord(params)
    switch (method) {
      case 'turn/started': {
        this.noteTurnStart(asRecord(data.turn).id)
        return [this.#status('running')]
      }
      case 'turn/completed': {
        const turn = asRecord(data.turn)
        const id = textOf(turn.id)
        const aborted = ABORTED_TURN_STATUSES.has(String(turn.status ?? ''))
        if (id !== undefined) {
          this.#endedTurns.add(id)
          if (this.activeTurnId === id) this.activeTurnId = undefined
        }
        const completed: ExecutorEventDraft = { kind: 'turn_completed', ...(this.#usage === undefined ? {} : { usage: this.#usage }), ...(this.#context === undefined ? {} : { context: this.#context }) }
        return [completed, this.#status(aborted ? 'stopped' : 'idle')]
      }
      case 'item/agentMessage/delta': {
        const delta = String(data.delta ?? '')
        if (delta.length === 0) return []
        this.#deltaItems.add(String(data.itemId ?? ''))
        return [this.#messageText.append(textOf(data.turnId) ?? this.activeTurnId, data.itemId, delta)]
      }
      case 'item/reasoning/textDelta':
      case 'item/reasoning/summaryTextDelta': {
        this.#deltaItems.add(String(data.itemId ?? ''))
        return [{ kind: 'thinking', delta: String(data.delta ?? '') }]
      }
      case 'item/started':
        return this.#item('item/started', data)
      case 'item/completed':
        return this.#item('item/completed', data)
      case 'thread/tokenUsage/updated': {
        this.#captureUsage(data)
        return [{ kind: 'raw', sourceType: method, payload: params }]
      }
      case 'error': {
        // willRetry = true：CLI 正在自愈重连（如 responseStreamDisconnected「Reconnecting... 2/5」），本轮还会继续——
        // 不是终态，翻成 raw，否则封闭执行与普通派工都会把一次瞬断当成本轮结束（F005-CODE-011）。重试用尽时 CLI 会再发 willRetry = false。
        if (data.willRetry === true) return [{ kind: 'raw', sourceType: 'error/willRetry', payload: params }]
        const error = asRecord(data.error)
        const code = errorCodeOf(error)
        const message = textOf(error.message) ?? 'codex error（原生 error 通知未带 message）'
        // F014 T008：额度类失败都是账户级；原文「try again at …」解析出重置时刻（本机时区），认不出只留原文。
        const resetsAt = code === 'rate_limited' ? tryAgainAt(message, this.#now()) : undefined
        return [
          {
            kind: 'error',
            code,
            message,
            ...(code === 'rate_limited' ? { limitScope: 'account' as const } : {}),
            ...(resetsAt === undefined ? {} : { resetsAt }),
          },
        ]
      }
      default:
        return [{ kind: 'raw', sourceType: method, payload: params }]
    }
  }

  /** 一条服务端请求 → 审批请求 / 提问事件（未分类的在会话里走 raw + 应答兜底）。 */
  serverRequest(requestId: string, method: string, params: unknown): ExecutorEventDraft[] {
    const kind = classifyServerRequest(method)
    if (kind === 'approval') {
      const subject = approvalSubjectFor(method, params, itemId => this.#patchPaths.get(itemId))
      return [
        {
          kind: 'approval_request',
          requestId,
          approvalKind: approvalKindFor(method),
          detail: { method, params },
          ...(subject === undefined ? {} : { subject }),
        },
      ]
    }
    // 本适配器在会话层立即自动结算提问（v0.1 没有作答入口），所以事件自报不可应答。
    if (kind === 'input') return [inputRequestDraft(requestId, params, false)]
    return []
  }

  #status(state: ExecutorState): ExecutorEventDraft {
    const sessionId = this.#sessionId()
    return { kind: 'status', state, ...(sessionId === undefined ? {} : { sessionId }) }
  }

  #item(method: string, data: Data): ExecutorEventDraft[] {
    const item = asRecord(data.item)
    const type = textOf(item.type)
    if (type === undefined) return [{ kind: 'raw', sourceType: method, payload: data }]
    const callId = String(item.id ?? '')
    const started = method === 'item/started'

    if (TOOL_ITEMS.has(type)) {
      if (started) {
        const paths = type === 'fileChange' ? changedPaths(item) : undefined
        if (paths !== undefined) this.#patchPaths.set(callId, paths)
        return [{ kind: 'tool_use', callId, name: toolName(type, item), input: toolInput(type, item) }]
      }
      this.#patchPaths.delete(callId)
      const status = toolResultStatus(type, item)
      return [{ kind: 'tool_result', callId, output: toolOutput(type, item), ...(status === undefined ? {} : { status }) }]
    }

    if (!started && type === 'agentMessage') {
      const text = String(item.text ?? '')
      return text.length > 0 && !this.#deltaItems.has(callId) ? [this.#messageText.append(textOf(data.turnId) ?? this.activeTurnId, item.id, text)] : []
    }
    if (!started && type === 'reasoning' && !this.#deltaItems.has(callId)) {
      const text = reasoningText(item)
      return text.length > 0 ? [{ kind: 'thinking', delta: text }] : []
    }
    if (!started && type === 'functionCallOutput') {
      return [{ kind: 'tool_result', callId: String(item.callId ?? callId), output: item.output ?? item }]
    }
    return [{ kind: 'raw', sourceType: `item/${type}`, payload: data }]
  }

  #captureUsage(data: Data): void {
    const tokenUsage = asRecord(data.tokenUsage)
    const last = asRecord(tokenUsage.last)
    if (Object.keys(last).length === 0) return
    // F014 T016：上下文占用 = 本轮输入（已含缓存）与模型的上下文窗口；没有窗口不给。
    if (typeof last.inputTokens === 'number' && typeof tokenUsage.modelContextWindow === 'number' && tokenUsage.modelContextWindow > 0) this.#context = { used: last.inputTokens, window: tokenUsage.modelContextWindow }
    this.#usage = {
      ...(typeof last.inputTokens === 'number' ? { inputTokens: last.inputTokens } : {}),
      ...(typeof last.outputTokens === 'number' ? { outputTokens: last.outputTokens } : {}),
      ...(typeof last.totalTokens === 'number' ? { totalTokens: last.totalTokens } : {}),
    }
  }
}

export { approvalKindFor, approvalResultFor, classifyServerRequest, MCP_ELICITATION_METHOD, USER_INPUT_METHOD } from './approvals.ts'
export type { ServerRequestClass } from './approvals.ts'
