/**
 * F016 T012 — 供能力只读的执行工具调用读取（spec `FR-009` / `TR-002` / `IR-007`；design §4「Core 读接口」）。
 *
 * 在库包 `session-log-reader` 的锚点轮读取（#10）之上附四样：执行器 id、`tool/result` 正文（截断到 16 KiB，只供展示）、
 * shell 调用的命令证据 `commandEvidence`（命令原文与退出码取自**完整**正文，只截断输出——各执行器的正文都是 JSON，截断后再解析
 * 会丢退出码，F016-CODE-005）、F018 审批记录里按 `call_id` 关联的决定。审批拒绝只看这里，不解析日志正文——zcode 被拒的
 * 调用在日志里只有关轮补写，各执行器的拒绝正文也各不相同（F016 DQ-001）。回送失败或仍在回送的应答不算决定。
 */
import { approvalIntentFacts } from '@qiaozhi/orkest-core-domain'
import type { CoreStore } from '@qiaozhi/orkest-core-storage'
import { anchorTurnCalls, commandEvidenceOf } from '@qiaozhi/orkest-session-log-reader'
import type { CommandEvidence, LoggedToolCall } from '@qiaozhi/orkest-session-log-reader'

import type { Rejection } from './dispatch-types.ts'
import { reject } from './rejection.ts'

/** 结果正文与命令输出的长度上限（字符）。 */
export const RESULT_TEXT_MAX = 16 * 1024

export interface ExecutionCall extends LoggedToolCall {
  /** 本执行器的 shell 调用：从完整结果正文取的命令证据（输出截断到 {@link RESULT_TEXT_MAX}）；其它调用缺省。 */
  readonly commandEvidence?: CommandEvidence
  /** 按 `call_id` 关联的 Orkest 审批决定（已回送的）；没有应答或回送失败时缺省。 */
  readonly approval?: 'allowed' | 'denied'
}

export interface ExecutionCalls {
  readonly executorId: string
  readonly found: boolean
  readonly calls: readonly ExecutionCall[]
  /** 会话日志读不出时的原因。 */
  readonly unreadable?: string
  /**
   * 读不出的类别（F016-CODE-058，只在 `unreadable` 时给）：`not_found` = 上游明确说会话不存在、`rejected` = 日志在但上游拒绝解析
   * （损坏 / 格式不支持），二者重读也不会变；`transient` = 其余（锁住、取消、关停中……），稍后可能读得出。
   */
  readonly unreadableKind?: UnreadableKind
}

export type UnreadableKind = 'not_found' | 'rejected' | 'transient'

/**
 * 按错误名分类（不用 instanceof：跨模块副本的类身份不可靠，同 recovery.ts）。名字取自 dsh 0.2.1 `dsh-session-persistence`；
 * 上游改名时退回 `transient`（调用方不落结论、留给对账），不会把暂时的错误误判为永久。
 */
const PERMANENT: Readonly<Record<string, UnreadableKind>> = {
  SessionPersistenceNotFoundError: 'not_found',
  SessionPersistenceCorruptionError: 'rejected',
  SessionFormatUnsupportedError: 'rejected',
}

function unreadableKindOf(error: unknown, signal: AbortSignal | undefined): UnreadableKind {
  if (signal?.aborted === true || !(error instanceof Error)) return 'transient'
  return PERMANENT[error.name] ?? 'transient'
}

export interface ExecutionCallsDeps {
  readonly store: Pick<CoreStore, 'get' | 'list'>
  /** `signal`：调用方取消（F016-CODE-042，design §5「取消」）；实现须在读之前与读之后检查。 */
  readonly readSessionEvents: (sessionId: string, signal?: AbortSignal) => Promise<readonly unknown[]>
}

/** `signal` 透传到会话日志读取；已取消 → 不读日志，按「读不出」返回（不是结论，调用方不落记录）。 */
export async function readExecutionCalls(deps: ExecutionCallsDeps, executionId: string, signal?: AbortSignal): Promise<ExecutionCalls | Rejection> {
  const exec = deps.store.get('executions', executionId)
  if (exec === undefined) return reject('execution_unknown', `执行不存在：${executionId}`)
  let events: readonly unknown[]
  try {
    signal?.throwIfAborted()
    events = await deps.readSessionEvents(exec.executor_session_id, signal)
    signal?.throwIfAborted()
  } catch (error) {
    return {
      executorId: exec.executor_id, found: false, calls: [], unreadable: `会话日志不可读：${error instanceof Error ? error.message : String(error)}`,
      unreadableKind: unreadableKindOf(error, signal),
    }
  }
  const decisions = decisionsOf(deps, executionId)
  const turn = anchorTurnCalls(events, executionId)
  return {
    executorId: exec.executor_id,
    found: turn.found,
    calls: turn.calls.map(c => {
      const approval = decisions.get(c.callId)
      const evidence = commandEvidenceOf(exec.executor_id, c, { outputMax: RESULT_TEXT_MAX })
      const text = c.resultText === undefined ? {} : { resultText: c.resultText.length > RESULT_TEXT_MAX ? c.resultText.slice(0, RESULT_TEXT_MAX) : c.resultText }
      return { ...c, ...text, ...(evidence === undefined ? {} : { commandEvidence: evidence }), ...(approval === undefined ? {} : { approval }) }
    }),
  }
}

/** 本执行已回送的审批决定，按 `call_id`。 */
function decisionsOf(deps: ExecutionCallsDeps, executionId: string): ReadonlyMap<string, 'allowed' | 'denied'> {
  const out = new Map<string, 'allowed' | 'denied'>()
  for (const op of deps.store.list('operations')) {
    if (op.kind !== 'approval' || op.execution_id !== executionId || op.state !== 'settled') continue
    const facts = approvalIntentFacts(op.intent)
    const callId = facts.call_id ?? facts.subject?.call_id
    if (callId !== undefined) out.set(callId, op.outcome === 'deny' ? 'denied' : 'allowed')
  }
  return out
}
