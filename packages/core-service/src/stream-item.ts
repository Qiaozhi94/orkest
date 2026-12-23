/**
 * F002 统一事件 → 浏览器可序列化条目与执行事件流（从 wiring.ts 拆出，守住文件行数上限）。
 */
import type { ExecutorEvent } from '@qiaozhi/orkest-contracts'
import { TERMINAL_OBSERVED_STATES } from '@qiaozhi/orkest-core-domain'
import type { ObservedState } from '@qiaozhi/orkest-core-domain'
import { anchorTurnCalls } from '@qiaozhi/orkest-session-log-reader'

import { abortable } from './abortable.ts'
import type { ExecutionStreamItem } from './types.ts'
import type { CoreHost } from './wiring-types.ts'

export function isTurnEnd(event: ExecutorEvent): boolean {
  // F014 T013：回收引起的退出不是轮次结束（空闲时才回收，没有在飞的轮次）。
  return event.kind === 'turn_completed' || event.kind === 'error' || (event.kind === 'status' && (event.state === 'stopped' || (event.state === 'exited' && event.cause !== 'recycled')))
}

/** F002 统一事件 → 浏览器可序列化条目（审批详情转成 JSON 字符串，避免任意结构穿过 Remote 边界）。 */
export function toStreamItem(event: ExecutorEvent): ExecutionStreamItem {
  const base = { kind: event.kind, ...(event.seq === undefined ? {} : { seq: event.seq }) }
  switch (event.kind) {
    case 'text': case 'thinking': return { ...base, delta: event.delta }
    case 'tool_use': return { ...base, callId: event.callId, name: event.name, detailJson: JSON.stringify(event.input ?? null) }
    case 'tool_result': return { ...base, callId: event.callId, detailJson: JSON.stringify(event.output ?? null), ...(event.status === undefined ? {} : { status: event.status }) }
    case 'approval_request': return {
      ...base, requestId: event.requestId, approvalKind: event.approvalKind, detailJson: JSON.stringify(event.detail ?? null),
      ...(event.options === undefined ? {} : { optionsJson: JSON.stringify(event.options) }),
    }
    case 'input_request': return {
      ...base, requestId: event.requestId, message: event.prompt,
      // F008 IR-003：多题提问的题目、是否可应答、发起方（子 agent）原样带给界面（JSON 串，不让任意结构穿过 Remote 边界）。
      ...(event.questions === undefined ? {} : { questionsJson: JSON.stringify(event.questions) }),
      ...(event.answerable === false ? { answerable: false } : {}), ...(event.origin === undefined ? {} : { origin: event.origin }),
    }
    case 'status': return { ...base, state: event.state }
    case 'error': return { ...base, code: event.code, message: event.message }
    default: return base
  }
}

export async function* streamExecutionEvents(
  host: Pick<CoreHost, 'store' | 'executors' | 'readSessionEvents'>,
  executionId: string,
  signal?: AbortSignal,
): AsyncIterable<ExecutionStreamItem> {
  const exec = host.store.get('executions', executionId)
  if (exec === undefined) return
  if ((TERMINAL_OBSERVED_STATES as readonly ObservedState[]).includes(exec.observed_state)) {
    signal?.throwIfAborted()
    const events = await host.readSessionEvents(exec.executor_session_id, signal)
    signal?.throwIfAborted()
    for (const call of anchorTurnCalls(events, executionId).calls) {
      const detailJson = call.hasSupplement ? JSON.stringify(call.supplement) : call.argumentsText
      yield { kind: 'tool_use', callId: call.callId, name: call.name, ...(detailJson === undefined ? {} : { detailJson }) }
      if (call.result !== 'unknown') {
        yield { kind: 'tool_result', callId: call.callId, status: call.result === 'executed' ? 'completed' : 'failed' }
      }
    }
    return
  }
  const since = exec.started_at === undefined ? undefined : Date.parse(exec.started_at)
  for await (const event of abortable(host.executors.events(exec.executor_session_id), signal)) {
    if (since !== undefined && event.at < since) continue
    yield toStreamItem(event)
    if (isTurnEnd(event)) return
  }
}
