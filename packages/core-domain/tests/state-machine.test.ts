/**
 * T005 — spec §5 的两张状态机、终态映射表与在飞判定。
 *
 * 合法转移表在本文件里**独立写一遍**（不从实现导入），再对「状态 × 事件」全组合穷举：
 * 表内的必须按表转移，表外的必须被拒绝。这样实现里多放行或漏放行任何一条都会红。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  DISPATCH_STATES,
  OBSERVED_STATES,
  TERMINAL_OBSERVED_STATES,
  inFlightDispatchOf,
  settlementOf,
  FAILURE_DETAIL_MAX,
  transitionDispatch,
  transitionExecution,
} from '../src/index.ts'
import type { DispatchEvent, DispatchStatus, ExecutionEvent, ObservedState, Settlement } from '../src/index.ts'

const SETTLED: Settlement = { state: 'settled', adoption: 'pending' }
const FAILED_INTERRUPTED: Settlement = { state: 'failed', failure_code: 'interrupted', adoption: 'pending' }

// ---------------------------------------------------------------- Dispatch

const DISPATCH_EVENTS: readonly DispatchEvent[] = [
  { type: 'handed_off' },
  { type: 'cancel' },
  { type: 'start_interrupted' },
  // F037：交付窗口内崩溃且读不出日志——只在 pending_start 接受，其余状态全拒（全组合表覆盖正反两面）。
  { type: 'delivery_unknown' },
  { type: 'start_rejected', code: 'session_busy' },
  { type: 'execution_settled', settlement: SETTLED },
  { type: 'execution_settled', settlement: FAILED_INTERRUPTED },
  { type: 'abandon', observed: 'unknown' },
  { type: 'abandon', observed: 'running' },
  // F004：交付前装配失败（DOC-057：F005 复检发现原表漏了它）。
  { type: 'assembly_failed', code: 'missing_source' },
  // F005：推荐派工的四个事件（只允许 proposed → pending_start / cancelled）。
  { type: 'propose' },
  { type: 'confirm' },
  { type: 'reject' },
  { type: 'expire' },
]

/** 独立的期望表：key = `${state}|${事件描述}`，value = 期望的下一状态。 */
function dispatchKey(state: string, event: DispatchEvent): string {
  switch (event.type) {
    case 'start_rejected': return `${state}|start_rejected`
    case 'execution_settled': return `${state}|execution_settled:${event.settlement.state}`
    case 'abandon': return `${state}|abandon:${event.observed}`
    case 'assembly_failed': return `${state}|assembly_failed`
    default: return `${state}|${event.type}`
  }
}

const DISPATCH_LEGAL: ReadonlyMap<string, DispatchStatus> = new Map([
  ['pending_start|handed_off', { state: 'submitted' }],
  ['pending_start|cancel', { state: 'cancelled' }],
  ['pending_start|start_interrupted', { state: 'failed', failure_code: 'start_interrupted' }],
  ['pending_start|delivery_unknown', { state: 'failed', failure_code: 'delivery_unknown' }],
  ['pending_start|start_rejected', { state: 'failed', failure_code: 'session_busy' }],
  ['submitted|execution_settled:settled', { state: 'settled' }],
  ['submitted|execution_settled:failed', { state: 'failed', failure_code: 'interrupted' }],
  ['submitted|abandon:unknown', { state: 'failed', failure_code: 'unreachable' }],
  ['pending_start|assembly_failed', { state: 'failed', failure_code: 'missing_source' }],
  ['proposed|confirm', { state: 'pending_start' }],
  ['proposed|reject', { state: 'cancelled' }],
  ['proposed|expire', { state: 'cancelled' }],
] as const)

test('Dispatch：状态 × 事件全组合，表内按表转移、表外一律拒绝', () => {
  let legalSeen = 0
  for (const state of DISPATCH_STATES) {
    for (const event of DISPATCH_EVENTS) {
      const key = dispatchKey(state, event)
      const result = transitionDispatch({ state }, event)
      const expected = DISPATCH_LEGAL.get(key)
      if (expected === undefined) {
        assert.equal(result.ok, false, `${key} 应被拒绝`)
        if (!result.ok) assert.ok(result.reason.length > 0, `${key} 的拒绝要带原因`)
      } else {
        legalSeen += 1
        assert.deepEqual(result, { ok: true, next: expected }, key)
      }
    }
  }
  assert.equal(legalSeen, DISPATCH_LEGAL.size, '期望表的每一行都被覆盖到')
})

test('Dispatch：F002 同步拒绝原样带出失败码（不同码不互相冒充）', () => {
  assert.deepEqual(
    transitionDispatch({ state: 'pending_start' }, { type: 'start_rejected', code: 'rate_limited' }),
    { ok: true, next: { state: 'failed', failure_code: 'rate_limited' } },
  )
})

test('BUG-20261009001：start_rejected 带原因原文时落 failure_detail（截断到上限），不带或为空时不写', () => {
  assert.deepEqual(transitionDispatch({ state: 'pending_start' }, { type: 'start_rejected', code: 'unsupported', detail: '当前默认模型没有深度 max' }),
    { ok: true, next: { state: 'failed', failure_code: 'unsupported', failure_detail: '当前默认模型没有深度 max' } })
  const long = transitionDispatch({ state: 'pending_start' }, { type: 'start_rejected', code: 'unsupported', detail: 'x'.repeat(FAILURE_DETAIL_MAX + 10) })
  assert.equal(long.ok && long.next.failure_detail?.length, FAILURE_DETAIL_MAX)
  assert.deepEqual(transitionDispatch({ state: 'pending_start' }, { type: 'start_rejected', code: 'unsupported', detail: '' }),
    { ok: true, next: { state: 'failed', failure_code: 'unsupported' } })
  assert.deepEqual(transitionDispatch({ state: 'pending_start' }, { type: 'start_rejected', code: 'unsupported' }),
    { ok: true, next: { state: 'failed', failure_code: 'unsupported' } })
})

test('Dispatch：放弃 unknown 后，重新探测得到的结算不再改动已终结的 Dispatch', () => {
  const abandoned = transitionDispatch({ state: 'submitted' }, { type: 'abandon', observed: 'unknown' })
  assert.ok(abandoned.ok)
  const reprobed = transitionExecution('unknown', {
    type: 'reprobe', result: { reachable: true, anchorTurn: 'ended', stopRequested: false },
  })
  assert.deepEqual(reprobed, { ok: true, next: 'completed' })
  const settlement = settlementOf('completed')
  assert.ok(settlement !== null)
  const after = transitionDispatch(abandoned.next, { type: 'execution_settled', settlement })
  assert.equal(after.ok, false)
})

// ---------------------------------------------------------------- ExecutionRef

const EXECUTION_EVENTS: readonly ExecutionEvent[] = [
  { type: 'first_visible_event' },
  { type: 'approval_requested' },
  { type: 'approval_answered' },
  { type: 'input_requested' },
  { type: 'input_answered' },
  { type: 'turn_completed' },
  { type: 'turn_failed' },
  { type: 'turn_stopped' },
  { type: 'turn_interrupted', stopRequested: false },
  { type: 'turn_interrupted', stopRequested: true },
  { type: 'unreachable' },
  { type: 'reprobe', result: { reachable: false } },
  { type: 'reprobe', result: { reachable: true, anchorTurn: 'ended', stopRequested: false } },
  { type: 'reprobe', result: { reachable: true, anchorTurn: 'closed_or_missing', stopRequested: false } },
  { type: 'reprobe', result: { reachable: true, anchorTurn: 'closed_or_missing', stopRequested: true } },
  { type: 'reprobe', result: { reachable: true, anchorTurn: 'failed', stopRequested: false } },
  { type: 'reprobe', result: { reachable: true, anchorTurn: 'stopped', stopRequested: false } },
]

function executionKey(state: string, event: ExecutionEvent): string {
  switch (event.type) {
    case 'turn_interrupted': return `${state}|turn_interrupted:${event.stopRequested ? 'stop' : 'nostop'}`
    case 'reprobe':
      return event.result.reachable
        ? `${state}|reprobe:${event.result.anchorTurn}:${event.result.stopRequested ? 'stop' : 'nostop'}`
        : `${state}|reprobe:unreachable`
    default: return `${state}|${event.type}`
  }
}

const ACTIVE = ['starting', 'running', 'waiting_approval', 'waiting_input'] as const

const EXECUTION_LEGAL: ReadonlyMap<string, ObservedState> = new Map<string, ObservedState>([
  ['starting|first_visible_event', 'running'],
  ['starting|approval_requested', 'waiting_approval'],
  ['running|approval_requested', 'waiting_approval'],
  ['waiting_approval|approval_answered', 'running'],
  // F008 spec §5：提问到达；审批答完而提问仍挂着；等作答时来审批；作答已回传。审批优先，等审批时再来提问不转移。
  ['starting|input_requested', 'waiting_input'],
  ['running|input_requested', 'waiting_input'],
  ['waiting_approval|input_requested', 'waiting_input'],
  ['waiting_input|approval_requested', 'waiting_approval'],
  ['waiting_input|input_answered', 'running'],
  ...ACTIVE.flatMap(s => [
    [`${s}|turn_completed`, 'completed'],
    [`${s}|turn_failed`, 'failed'],
    [`${s}|turn_stopped`, 'stopped'],
    [`${s}|turn_interrupted:nostop`, 'interrupted'],
    [`${s}|turn_interrupted:stop`, 'stopped'],
    [`${s}|unreachable`, 'unknown'],
  ] as [string, ObservedState][]),
  ['unknown|unreachable', 'unknown'],
  ['unknown|reprobe:unreachable', 'unknown'],
  ['unknown|reprobe:ended:nostop', 'completed'],
  ['unknown|reprobe:closed_or_missing:nostop', 'interrupted'],
  ['unknown|reprobe:closed_or_missing:stop', 'stopped'],
  // 规格变更（T019）：锚点轮次错误结束 → failed；用户停止 → stopped。
  ['unknown|reprobe:failed:nostop', 'failed'],
  ['unknown|reprobe:stopped:nostop', 'stopped'],
])

test('ExecutionRef：状态 × 事件全组合，表内按表转移、表外一律拒绝', () => {
  let legalSeen = 0
  for (const state of OBSERVED_STATES) {
    for (const event of EXECUTION_EVENTS) {
      const key = executionKey(state, event)
      const result = transitionExecution(state, event)
      const expected = EXECUTION_LEGAL.get(key)
      if (expected === undefined) {
        assert.equal(result.ok, false, `${key} 应被拒绝`)
      } else {
        legalSeen += 1
        assert.deepEqual(result, { ok: true, next: expected }, key)
      }
    }
  }
  assert.equal(legalSeen, EXECUTION_LEGAL.size, '期望表的每一行都被覆盖到')
})

test('ExecutionRef：终态不接受任何事件', () => {
  for (const state of TERMINAL_OBSERVED_STATES) {
    for (const event of EXECUTION_EVENTS) assert.equal(transitionExecution(state, event).ok, false)
  }
  assert.deepEqual([...TERMINAL_OBSERVED_STATES].sort(), ['completed', 'failed', 'interrupted', 'stopped'])
})

// ---------------------------------------------------------------- 终态映射表（spec §5，逐行）

test('映射表 completed → settled', () => {
  assert.deepEqual(settlementOf('completed'), { state: 'settled', adoption: 'pending' })
})

test('映射表 stopped（用户主动停止）→ settled，adoption 保持 pending', () => {
  assert.deepEqual(settlementOf('stopped'), { state: 'settled', adoption: 'pending' })
})

test('映射表 failed → failed + F002 失败分类；未分类落 protocol', () => {
  assert.deepEqual(settlementOf('failed', 'rate_limited'), { state: 'failed', failure_code: 'rate_limited', adoption: 'pending' })
  assert.deepEqual(settlementOf('failed'), { state: 'failed', failure_code: 'protocol', adoption: 'pending' })
})

test('映射表 interrupted → failed(interrupted)', () => {
  assert.deepEqual(settlementOf('interrupted'), FAILED_INTERRUPTED)
})

test('映射表：中断但有 stop operation → ExecutionRef stopped、Dispatch settled（主动停止优先）', () => {
  const observed = transitionExecution('running', { type: 'turn_interrupted', stopRequested: true })
  assert.deepEqual(observed, { ok: true, next: 'stopped' })
  assert.deepEqual(settlementOf('stopped'), SETTLED)
})

test('映射表 unknown → 无结算，Dispatch 保持 submitted（非终态）', () => {
  assert.equal(settlementOf('unknown'), null)
  for (const s of ACTIVE) assert.equal(settlementOf(s), null)
})

test('映射表 unknown + 放弃 → failed(unreachable)，ExecutionRef 不被伪造成终态', () => {
  assert.deepEqual(
    transitionDispatch({ state: 'submitted' }, { type: 'abandon', observed: 'unknown' }),
    { ok: true, next: { state: 'failed', failure_code: 'unreachable' } },
  )
})

// ---------------------------------------------------------------- 在飞判定（只看非终态 Dispatch）

test('在飞：pending_start 与 submitted 计入；其余状态不计入；按目标成员区分', () => {
  const ds = [
    { dispatch_id: 'd1', target_participant_id: 'p1', state: 'settled' as const },
    { dispatch_id: 'd2', target_participant_id: 'p1', state: 'pending_start' as const },
    { dispatch_id: 'd3', target_participant_id: 'p2', state: 'submitted' as const },
    { dispatch_id: 'd4', target_participant_id: 'p3', state: 'cancelled' as const },
    { dispatch_id: 'd5', target_participant_id: 'p3', state: 'failed' as const },
  ]
  assert.equal(inFlightDispatchOf('p1', ds)?.dispatch_id, 'd2')
  assert.equal(inFlightDispatchOf('p2', ds)?.dispatch_id, 'd3')
  assert.equal(inFlightDispatchOf('p3', ds), undefined)
  assert.equal(inFlightDispatchOf('p4', ds), undefined)
})

test('在飞：放弃 unknown（Dispatch → failed(unreachable)）后该成员立即不再在飞', () => {
  const abandoned = transitionDispatch({ state: 'submitted' }, { type: 'abandon', observed: 'unknown' })
  assert.ok(abandoned.ok)
  const ds = [{ target_participant_id: 'p1', state: abandoned.next.state }]
  assert.equal(inFlightDispatchOf('p1', ds), undefined)
})
