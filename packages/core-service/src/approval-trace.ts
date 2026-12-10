/**
 * F018 T026 — 审批记录的读时派生（spec FR-008 / TR-001 / TR-002 / AC-006；design §4「Event / Trace Contract」）。
 *
 * 两列，分开给（design §6：Orkest 应答的与 CLI 自行处理的分开列）：
 * - **Orkest 应答**（`answered`）：本范围内每条审批 operation，经 `approvalIntentFacts` 读依据、调用摘要、动作与红线 id；
 *   决定取结算结果（失败 = 应答未送达）。旧记录缺键读作「人工 · 无摘要」。这是重启后仍可读的真源。
 * - **CLI 自行处理**（`cliHandled`）：本执行锚点轮里的工具调用（approval-trace-log.ts，读**持久会话日志**），排除宿主工具；
 *   `callId` 能对上本执行某条应答的 `call_id` 的以应答为准（不进这一列，结果挂在那条应答的 `callResult` 上），
 *   对不上的按结果分「CLI 自行放行 · 已执行 / CLI 处理 · 未成功 / 未知」——**不把「没有审批请求」直接记成放行**。
 *   入参为空或缺失标 `inputMissing`（「入参未记录」，不猜）；有入参补充即用它补齐。
 * - 应答没有 `call_id`（旧记录或执行器给不出调用 id）时无从关联：`answersWithoutCallId` 计数，界面据此提示
 *   「CLI 自行处理」一列可能含已应答的调用。
 * - 范围：单个执行、一次派工（全部执行）、或一个任务（其 Room 内全部派工）。会话日志读不出的执行列进 `unreadable`，不猜。
 */
import { HOST_TOOL_MCP_PREFIX, isToolInputUnavailable } from '@qiaozhi/orkest-contracts'
import type { ApprovalSubject } from '@qiaozhi/orkest-contracts'
import { TERMINAL_OBSERVED_STATES, approvalIntentFacts } from '@qiaozhi/orkest-core-domain'
import type { ApprovalAction, ApprovalBasis, ExecutionRef, ObservedState, Operation } from '@qiaozhi/orkest-core-domain'
import type { CoreStore } from '@qiaozhi/orkest-core-storage'

import { anchorTurnCalls } from './approval-trace-log.ts'
import type { LoggedToolCall } from './approval-trace-log.ts'
import type { Rejection } from './dispatch-types.ts'
import { HANDOFF_TOOL } from './handoff-intake.ts'
import { reject } from './rejection.ts'

export type ApprovalTraceScope = { readonly executionId: string } | { readonly dispatchId: string } | { readonly taskId: string }

/** 调用在会话日志里的结果：已执行 / 未成功（CLI 拒绝或执行失败）/ 未知（没有结果或关轮补写）。 */
export type ToolCallResult = 'executed' | 'unsuccessful' | 'unknown'

/** 一条 Orkest 应答。 */
export interface AnsweredApproval {
  readonly operationId: string
  readonly dispatchId: string
  readonly executionId: string
  readonly requestId?: string
  readonly callId?: string
  /** 调用摘要（旧记录没有 → 「无摘要」）。 */
  readonly subject?: ApprovalSubject
  readonly basis: ApprovalBasis
  /** 红线触发的卡：命中的红线 id（同 `basis.red_line_id`）。 */
  readonly redLineId?: string
  readonly action?: ApprovalAction
  /** `allowed` / `denied` 已回送；`not_delivered` = 回送失败（`failureCode`）；`pending` = 正在回送。 */
  readonly outcome: 'allowed' | 'denied' | 'not_delivered' | 'pending'
  readonly failureCode?: string
  readonly answeredAt: string
  /** 按 `call_id` 在会话日志里找到该调用时：它之后的结果。 */
  readonly callResult?: ToolCallResult
}

/** 一条 CLI 自行处理（未转交 Orkest）的工具调用。 */
export interface CliHandledCall {
  readonly dispatchId: string
  readonly executionId: string
  readonly callId: string
  readonly tool: string
  /** `cli_executed` = CLI 自行放行 · 已执行；`cli_unsuccessful` = CLI 处理 · 未成功（可能被 CLI 拒绝或执行失败）；`unknown` = 未知。 */
  readonly outcome: 'cli_executed' | 'cli_unsuccessful' | 'unknown'
  /** 入参 JSON（有入参补充时取补充）；`inputMissing` 时没有。 */
  readonly inputJson?: string
  /** 入参为空或缺失：显示「入参未记录」。 */
  readonly inputMissing: boolean
  /** 入参取自补充事件（晚到的完整入参）。 */
  readonly inputSupplemented: boolean
  /** 入参里的命令 / 路径 / 网址（取得到才有，便于一行展示）。 */
  readonly brief?: string
}

export interface ApprovalTrace {
  readonly answered: readonly AnsweredApproval[]
  readonly cliHandled: readonly CliHandledCall[]
  /** 会话日志读不出来的执行（原因原样）。 */
  readonly unreadable: readonly { readonly executionId: string; readonly reason: string }[]
  /** 没有 `call_id`、无法与日志关联的应答条数。 */
  readonly answersWithoutCallId: number
}

export interface ApprovalTraceDeps {
  readonly store: Pick<CoreStore, 'get' | 'list'>
  /** 只读打开会话日志（与 answer.ts 同一个读取器）。 */
  readonly readSessionEvents: (sessionId: string) => Promise<readonly unknown[]>
}

/** 宿主工具：Claude / zcode 的 MCP 前缀、OpenCode 的 `orkest_`；Codex 动态工具不加前缀（只认已登记的名字）。 */
const HOST_TOOL_PREFIXES = [HOST_TOOL_MCP_PREFIX, 'orkest_'] as const
const UNPREFIXED_HOST_TOOLS: ReadonlySet<string> = new Set([HANDOFF_TOOL.name])

export function isHostTool(name: string): boolean {
  return HOST_TOOL_PREFIXES.some(p => name.startsWith(p)) || UNPREFIXED_HOST_TOOLS.has(name)
}

const CLI_OUTCOME = { executed: 'cli_executed', unsuccessful: 'cli_unsuccessful', unknown: 'unknown' } as const

export async function readApprovalTrace(deps: ApprovalTraceDeps, scope: ApprovalTraceScope): Promise<ApprovalTrace | Rejection> {
  const executions = executionsIn(deps, scope)
  if ('ok' in executions) return executions
  const ids = new Set(executions.map(e => e.execution_id))
  const ops = deps.store.list('operations')
    .filter(o => o.kind === 'approval' && o.execution_id !== undefined && ids.has(o.execution_id))
    .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.operation_id.localeCompare(b.operation_id))
  const sessions = new Map<string, Promise<readonly unknown[]>>()
  const answered: AnsweredApproval[] = []
  const cliHandled: CliHandledCall[] = []
  const unreadable: { executionId: string; reason: string }[] = []
  for (const exec of executions) {
    const own = ops.filter(o => o.execution_id === exec.execution_id).map(o => answeredOf(o, exec))
    const log = await callsOf(deps, sessions, exec)
    if (typeof log === 'string') unreadable.push({ executionId: exec.execution_id, reason: log })
    const calls = typeof log === 'string' ? [] : log
    const byCall = new Map(calls.map(c => [c.callId, c]))
    answered.push(...own.map(a => {
      const call = a.callId === undefined ? undefined : byCall.get(a.callId)
      return call === undefined ? a : { ...a, callResult: call.result }
    }))
    const answeredCalls = new Set(own.flatMap(a => (a.callId === undefined ? [] : [a.callId])))
    for (const c of calls) if (!isHostTool(c.name) && !answeredCalls.has(c.callId)) cliHandled.push(cliCallOf(c, exec))
  }
  return { answered, cliHandled, unreadable, answersWithoutCallId: answered.filter(a => a.callId === undefined).length }
}

function executionsIn(deps: ApprovalTraceDeps, scope: ApprovalTraceScope): readonly ExecutionRef[] | Rejection {
  const s = (typeof scope === 'object' && scope !== null ? scope : {}) as Record<string, unknown>
  const all = deps.store.list('executions')
  if (typeof s.executionId === 'string' && s.executionId !== '') {
    const e = deps.store.get('executions', s.executionId)
    return e === undefined ? reject('execution_unknown', `执行不存在：${s.executionId}`) : [e]
  }
  if (typeof s.dispatchId === 'string' && s.dispatchId !== '') {
    if (deps.store.get('dispatches', s.dispatchId) === undefined) return reject('dispatch_not_found', `派工不存在：${s.dispatchId}`)
    return all.filter(e => e.dispatch_id === s.dispatchId).sort((a, b) => a.sequence - b.sequence)
  }
  if (typeof s.taskId === 'string' && s.taskId !== '') {
    if (deps.store.get('tasks', s.taskId) === undefined) return reject('task_not_found', `任务不存在：${s.taskId}`)
    const rooms = new Set(deps.store.list('rooms').filter(r => r.task_id === s.taskId).map(r => r.room_id))
    const dispatches = new Map(deps.store.list('dispatches').filter(d => rooms.has(d.room_id)).map(d => [d.dispatch_id, d]))
    const createdOf = (e: ExecutionRef): string => dispatches.get(e.dispatch_id)?.created_at ?? ''
    return all.filter(e => dispatches.has(e.dispatch_id))
      .sort((a, b) => createdOf(a).localeCompare(createdOf(b)) || a.dispatch_id.localeCompare(b.dispatch_id) || a.sequence - b.sequence)
  }
  return reject('invalid_input', '范围必须是 executionId、dispatchId 或 taskId 之一')
}

/** 本执行锚点轮的工具调用；日志读不出 / 已结束却找不到锚点 → 原因文本。同一会话只读一次。 */
async function callsOf(deps: ApprovalTraceDeps, sessions: Map<string, Promise<readonly unknown[]>>, exec: ExecutionRef): Promise<readonly LoggedToolCall[] | string> {
  const sessionId = exec.executor_session_id
  let pending = sessions.get(sessionId)
  if (pending === undefined) { pending = deps.readSessionEvents(sessionId); sessions.set(sessionId, pending) }
  let events: readonly unknown[]
  try {
    events = await pending
  } catch (error) {
    return `会话日志不可读：${error instanceof Error ? error.message : String(error)}`
  }
  const turn = anchorTurnCalls(events, exec.execution_id)
  if (turn.found) return turn.calls
  const ended = (TERMINAL_OBSERVED_STATES as readonly ObservedState[]).includes(exec.observed_state)
  // 进行中的执行可能还没写下锚点：此时没有记录，不算读不出。
  return ended ? '会话日志里找不到本次执行的锚点' : []
}

function answeredOf(op: Operation, exec: ExecutionRef): AnsweredApproval {
  const facts = approvalIntentFacts(op.intent)
  const intent = (typeof op.intent === 'object' && op.intent !== null ? op.intent : {}) as { request_id?: unknown; decision?: unknown }
  const callId = facts.call_id ?? facts.subject?.call_id
  const decision = op.state === 'settled' ? op.outcome : intent.decision
  const outcome: AnsweredApproval['outcome'] = op.state === 'failed' ? 'not_delivered' : op.state === 'settled' ? (decision === 'deny' ? 'denied' : 'allowed') : 'pending'
  return {
    operationId: op.operation_id, dispatchId: op.dispatch_id ?? exec.dispatch_id, executionId: exec.execution_id,
    ...(typeof intent.request_id === 'string' ? { requestId: intent.request_id } : {}),
    ...(callId === undefined ? {} : { callId }),
    ...(facts.subject === undefined ? {} : { subject: facts.subject }),
    basis: facts.basis,
    ...(facts.basis.red_line_id === undefined ? {} : { redLineId: facts.basis.red_line_id }),
    ...(facts.action === undefined ? {} : { action: facts.action }),
    outcome,
    ...(op.state === 'failed' && op.outcome !== undefined ? { failureCode: op.outcome } : {}),
    answeredAt: op.created_at,
  }
}

function parseJson(text: string | undefined): unknown {
  if (text === undefined) return undefined
  try { return JSON.parse(text) as unknown } catch { return text }
}

/** 空入参：缺失、null、空串、空对象、空数组。 */
function isEmptyInput(v: unknown): boolean {
  // F008 FR-004：适配器取不到入参时的标注不是真实入参（「入参未记录」）。
  if (v === undefined || v === null || v === '' || isToolInputUnavailable(v)) return true
  if (Array.isArray(v)) return v.length === 0
  return typeof v === 'object' && Object.keys(v).length === 0
}

function briefOf(input: unknown): string | undefined {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return undefined
  const o = input as Record<string, unknown>
  if (Array.isArray(o.command) && o.command.every(w => typeof w === 'string')) return o.command.join(' ')
  for (const key of ['command', 'cmd', 'file_path', 'filePath', 'path', 'url'] as const) if (typeof o[key] === 'string' && o[key] !== '') return o[key]
  return undefined
}

function cliCallOf(c: LoggedToolCall, exec: ExecutionRef): CliHandledCall {
  const declared = parseJson(c.argumentsText)
  const supplemented = c.hasSupplement && !isEmptyInput(c.supplement)
  const input = supplemented ? c.supplement : declared
  const missing = isEmptyInput(input)
  const brief = missing ? undefined : briefOf(input)
  return {
    dispatchId: exec.dispatch_id, executionId: exec.execution_id, callId: c.callId, tool: c.name, outcome: CLI_OUTCOME[c.result],
    ...(missing ? {} : { inputJson: typeof input === 'string' ? input : JSON.stringify(input) }),
    inputMissing: missing, inputSupplemented: supplemented,
    ...(brief === undefined ? {} : { brief }),
  }
}
