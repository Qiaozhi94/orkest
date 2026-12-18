/**
 * F003 T024 — 时间线纯模型：消息按 seq、Dispatch 跟在来源消息后、乐观行去重、悬挂引用、在飞判定。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { deliveryProgress, linkedTimeline, sourcePreview } from '../src/client/views/message-links-model.ts'
import { executorOfComboRef, inFlightOf, timelineOf } from '../src/client/timeline-model.ts'

const t = (s: number): string => new Date(Date.UTC(2026, 8, 24, 0, 0, s)).toISOString()
const combo = { executor_id: 'codex', model: 'm', combo_ref: 'codex//m/', combo_label: 'Codex · m' }
const dispatch = (id: string, source: string | undefined, state: string, at: number) => ({
  dispatch_id: id, room_id: 'R', origin: 'user', ...(source === undefined ? {} : { source_message_id: source }), target_participant_id: 'P', combo_snapshot: combo,
  instruction: 'x', context_sources: [], adoption: 'pending', state, idempotency_key: id, created_at: t(at),
}) as never
const message = (id: string, seq: number) => ({ message_id: id, room_id: 'R', seq, author_participant_id: 'U', body: id, mentions: [], body_digest: '', created_at: t(seq) }) as never

function view(over: Record<string, unknown> = {}) {
  return {
    room: null,
    participants: [{ participant_id: 'U', room_id: 'R', kind: 'user', state: 'active', joined_at: t(0) }, { participant_id: 'P', room_id: 'R', kind: 'agent', combo_ref: 'codex//m/', state: 'active', joined_at: t(0) }],
    messages: [message('m2', 2), message('m1', 1)],
    dispatches: [dispatch('d2', 'm2', 'submitted', 20), dispatch('d1', 'm1', 'settled', 10), dispatch('d0', 'gone', 'failed', 5)],
    executions: [
      { execution_id: 'e1a', dispatch_id: 'd1', sequence: 1, observed_state: 'failed' },
      { execution_id: 'e1b', dispatch_id: 'd1', sequence: 2, observed_state: 'completed' },
      { execution_id: 'e2', dispatch_id: 'd2', sequence: 1, observed_state: 'running' },
    ],
    timeline: [{ sourceKey: 'dispatch:d0:pending_start', kind: 'dispatch', at: t(5), missing: ['source_message'] }],
    ...over,
  } as never
}

test('顺序：消息按 seq，各自的 Dispatch 紧跟其后；找不到来源消息的排末尾并带缺失标记；取最新一次执行', () => {
  const entries = timelineOf(view())
  assert.deepEqual(entries.map(e => (e.kind === 'message' ? `M:${e.message.message_id}` : e.kind === 'dispatch' ? `D:${e.dispatch.dispatch_id}` : e.kind === 'lifecycle' ? `L:${e.event.event_id}` : `A:${e.report.id}`)), ['M:m1', 'D:d1', 'M:m2', 'D:d2', 'D:d0'])
  const d1 = entries[1]
  assert.equal(d1?.kind === 'dispatch' && d1.execution?.execution_id, 'e1b')
  const d0 = entries[4]
  assert.deepEqual(d0?.kind === 'dispatch' && d0.missing, ['source_message'])
  assert.equal(entries[0]?.kind === 'message' && entries[0].fromUser, true)
})

test('F056 历史多人回执共用指令，筛选跟随真实来源，保留无来源的消息', () => {
  const entries = timelineOf(view({
    messages: [message('m1', 1), message('m2', 2), message('无派工', 3)],
    dispatches: [dispatch('d1', 'm1', 'settled', 10), dispatch('d2', 'm2', 'submitted', 20),
      { ...(dispatch('d3', 'm1', 'pending_start', 30) as object), target_participant_id: 'Q' }],
  }))
  const all = linkedTimeline(entries, 'all')
  assert.deepEqual(all.deliveries('m1').map(e => deliveryProgress(e.dispatch, e.execution)), ['已回复', '发送中'])
  const q = linkedTimeline(entries, 'Q')
  assert.deepEqual(q.visible.flatMap(e => e.kind === 'message' ? [e.message.message_id] : []), ['m1', '无派工'])
  assert.deepEqual(q.deliveries('m1').map(e => e.dispatch.dispatch_id), ['d3'])
  assert.deepEqual(q.deliveries('m2'), [])
})

test('F056 引用旧执行时不跳到重试的新回答，消息正文从原记录读取', () => {
  const state = { answers: {}, live: {} }
  assert.equal(sourcePreview({ kind: 'execution', id: 'e1a' }, view(), state), undefined)
  assert.equal(sourcePreview({ kind: 'execution', id: 'e1b' }, view(), state)?.label, 'm')
  assert.deepEqual(sourcePreview({ kind: 'message', id: 'm2' }, view(), state), { label: '我', body: 'm2' })
  assert.equal(sourcePreview({ kind: 'message', id: 'gone' }, view(), state), undefined)
})

test('乐观行：推送里还没有时照样显示；推送追上后不重复', () => {
  const extra = dispatch('d3', 'm2', 'pending_start', 30)
  assert.equal(timelineOf(view(), [extra]).filter(e => e.kind === 'dispatch').length, 4)
  assert.equal(timelineOf(view(), [dispatch('d2', 'm2', 'pending_start', 20)]).filter(e => e.kind === 'dispatch').length, 3)
})

test('在飞 = 非终态 Dispatch（pending_start / submitted），附最新执行', () => {
  const inflight = inFlightOf(view(), [dispatch('d3', 'm2', 'pending_start', 30)])
  assert.deepEqual(inflight.map(i => [i.dispatch.dispatch_id, i.execution?.execution_id]), [['d2', 'e2'], ['d3', undefined]])
})

test('组合 ref 的执行器段按 URI 解码；缺失 / 非法时为 undefined', () => {
  assert.equal(executorOfComboRef('claude-code//m/'), 'claude-code')
  assert.equal(executorOfComboRef('a%2Fb//m/'), 'a/b')
  assert.equal(executorOfComboRef(undefined), undefined)
  assert.equal(executorOfComboRef('%E0%A4%A//m/'), undefined)
})

const recommended = (id: string, at: number, over: Record<string, unknown> = {}) => ({
  ...(dispatch(id, undefined, 'proposed', at) as object), origin: 'member_recommended', parent_dispatch_id: 'd1', ...over,
}) as never

test('BUG-20260929005：没有来源消息的推荐派工按创建时间插到消息块之间，之后的新消息与新派工照常排在它后面', () => {
  const v = view({
    messages: [message('m1', 1), { ...(message('m2', 2) as object), created_at: t(40) }],
    dispatches: [dispatch('d1', 'm1', 'settled', 10), recommended('r1', 30, { state: 'submitted', confirmed_at: t(31) }), dispatch('d2', 'm2', 'submitted', 41)],
    timeline: [],
  })
  assert.deepEqual(timelineOf(v).map(e => (e.kind === 'message' ? `M:${e.message.message_id}` : e.kind === 'dispatch' ? `D:${e.dispatch.dispatch_id}` : e.kind === 'lifecycle' ? `L:${e.event.event_id}` : `A:${e.report.id}`)), ['M:m1', 'D:d1', 'D:r1', 'M:m2', 'D:d2'])
})

test('BUG-20260929012：过期且未确认的推荐派工不进时间线；被拒绝的与已确认的照常显示', () => {
  const v = view({
    messages: [message('m1', 1)],
    dispatches: [
      dispatch('d1', 'm1', 'settled', 10),
      recommended('expired', 20, { state: 'cancelled', recommendation_outcome: 'expired' }),
      recommended('rejected', 21, { state: 'cancelled', recommendation_outcome: 'rejected' }),
      recommended('accepted', 22, { state: 'settled', recommendation_outcome: 'accepted_as_is', confirmed_at: t(23) }),
      recommended('pending', 24),
    ],
    timeline: [],
  })
  assert.deepEqual(timelineOf(v).filter(e => e.kind === 'dispatch').map(e => (e.kind === 'dispatch' ? e.dispatch.dispatch_id : '')), ['d1', 'rejected', 'accepted', 'pending'])
})
