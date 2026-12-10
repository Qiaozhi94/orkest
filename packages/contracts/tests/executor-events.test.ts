/**
 * T003 / FR-004 / AC-014 — 统一事件流的契约形状（R-001 回灌后的十种 kind）。
 *
 * RED 判据：`input_request` 缺失、事件不带 `elapsedMs`、受理返回值带轮次终态字段，
 * 或原生协议对象能通过 `isExecutorEvent`，都算契约不成立。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  EXECUTOR_EVENT_KINDS,
  firstVisibleEventAt,
  isExecutorEvent,
  stampEvent,
} from '../src/index.ts'
import type { ExecutorEvent, ExecutorEventDraft } from '../src/index.ts'
import { acceptedExecution } from '../src/index.ts'

const drafts: readonly ExecutorEventDraft[] = [
  { kind: 'text', delta: 'hello' },
  { kind: 'thinking', delta: 'hmm' },
  { kind: 'tool_use', callId: 'c1', name: 'shell', input: { cmd: 'ls' } },
  { kind: 'tool_result', callId: 'c1', output: { stdout: 'ok' } },
  { kind: 'approval_request', requestId: 'r1', approvalKind: 'command_execution', detail: {} },
  { kind: 'input_request', requestId: 'q1', prompt: '要哪个分支？', options: [{ id: 'main', label: 'main' }] },
  { kind: 'status', state: 'running', sessionId: 's1' },
  { kind: 'error', code: 'protocol', message: 'boom' },
  { kind: 'turn_completed', usage: { outputTokens: 3 } },
  { kind: 'raw', sourceType: 'item.started', payload: { any: true } },
  // F018 IR-005：工具入参补充（只追加）。
  { kind: 'tool_input', callId: 'c1', input: { command: 'ls -la' } },
]

test('AC-014：契约含十一种 kind（F018 追加 tool_input），且 input_request 与 approval_request 分开', () => {
  assert.equal(EXECUTOR_EVENT_KINDS.length, 11)
  assert.equal(EXECUTOR_EVENT_KINDS.at(-1), 'tool_input', 'F018 IR-005：只追加在末尾，已有顺序不动')
  assert.deepEqual(drafts.map(d => d.kind), [...EXECUTOR_EVENT_KINDS], '样本覆盖全部 kind')
  assert.ok(EXECUTOR_EVENT_KINDS.includes('input_request'))
  assert.ok(EXECUTOR_EVENT_KINDS.includes('approval_request'))
  // 提问不是审批：两者的判别字段不同，消费方可据此分派到不同注意力类型。
  const ask = stampEvent({ kind: 'input_request', requestId: 'q1', prompt: '选哪个？' }, 1, 0)
  const approval = stampEvent(
    { kind: 'approval_request', requestId: 'q1', approvalKind: 'other', detail: {} },
    1,
    0,
  )
  assert.equal(ask.kind, 'input_request')
  assert.ok('prompt' in ask)
  assert.equal(approval.kind, 'approval_request')
  assert.ok(!('prompt' in approval))
})

test('AC-014 / TR-001：每种 kind 都带 at 与 elapsedMs，且可 JSON 往返', () => {
  for (const draft of drafts) {
    const event = stampEvent(draft, 1_700_000_000_000, 42)
    assert.equal(event.at, 1_700_000_000_000)
    assert.equal(event.elapsedMs, 42)
    assert.ok(isExecutorEvent(event), `${draft.kind} 必须通过统一流守卫`)
    assert.deepEqual(JSON.parse(JSON.stringify(event)), event, `${draft.kind} 必须可序列化`)
  }
})

test('AC-014：原生协议对象不得冒充统一事件', () => {
  assert.ok(!isExecutorEvent({ type: 'item.started', item: {} }))
  assert.ok(!isExecutorEvent({ kind: 'text', delta: 'x' }), '缺 at/elapsedMs 不算事件')
  assert.ok(!isExecutorEvent({ kind: 'made_up', at: 1, elapsedMs: 0 }))
  assert.ok(!isExecutorEvent(null))
})

test('AC-014：发起一轮的返回值只承诺「已受理 + executionId」', () => {
  const accepted = acceptedExecution('session-1', 'exec-1')
  assert.deepEqual(Object.keys(accepted).sort(), ['executionId', 'sessionId'])
  assert.equal(accepted.sessionId, 'session-1')
  assert.equal(accepted.executionId, 'exec-1')
  assert.ok(Object.isFrozen(accepted), '受理回执必须是冻结对象')
})

test('AC-014：受理回执在类型上不得含轮次终态字段', () => {
  const accepted = acceptedExecution('session-1', 'exec-1')
  // @ts-expect-error 轮次终态只由 turn_completed / error 事件给出
  void accepted.finalText
  // @ts-expect-error usage 不属于受理回执
  void accepted.usage
  assert.ok(!('finalText' in accepted) && !('usage' in accepted))
})

test('TR-002：首个可见事件忽略握手类 status / raw', () => {
  const events: readonly ExecutorEvent[] = [
    stampEvent({ kind: 'status', state: 'starting' }, 10, 0),
    stampEvent({ kind: 'raw', sourceType: 'x', payload: null }, 20, 10),
    stampEvent({ kind: 'thinking', delta: '…' }, 30, 20),
    stampEvent({ kind: 'text', delta: 'hi' }, 40, 30),
  ]
  assert.equal(firstVisibleEventAt(events), 30)
  assert.equal(firstVisibleEventAt([]), undefined)
})
