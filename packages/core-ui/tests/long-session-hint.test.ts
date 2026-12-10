/**
 * F014 T027（spec FR-016 / AC-013；VS-60）：提示只挂在该成员最新一条派工上；≥ 80% 才提示、CLI 不报不估算；在飞置灰；待生效与写摘要两态；没换成的结局句。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { Dispatch, ExecutionRef, RoomParticipant } from '@qiaozhi/orkest-core-service/types'

import { contextTitleOf, sessionNoteOf, summaryOutcomeOf } from '../src/client/views/session-note-model.ts'

const d = (id: string, extra: Partial<Dispatch> = {}): Dispatch => ({ dispatch_id: id, room_id: 'r', origin: 'user', target_participant_id: 'p', combo_snapshot: {}, instruction: 'i', context_sources: [], adoption: 'pending', state: 'settled', idempotency_key: id, created_at: `2026-11-02T10:00:0${id.at(-1) ?? '0'}.000Z`, ...extra } as Dispatch)
const e = (dispatchId: string, used?: number, window?: number): ExecutionRef => ({ execution_id: `e_${dispatchId}`, dispatch_id: dispatchId, sequence: 1, executor_id: 'x', runtime_id: 'local', executor_session_id: 's', observed_state: 'completed', cold_start: false, last_observed_at: 't', ...(used === undefined ? {} : { context_used: used }), ...(window === undefined ? {} : { context_window: window }) } as ExecutionRef)
const p = (extra: Partial<RoomParticipant> = {}): RoomParticipant => ({ participant_id: 'p', room_id: 'r', kind: 'agent', state: 'active', joined_at: 't', ...extra } as RoomParticipant)

test('≥ 80% 才提示，读数写百分比，悬停写 token；只挂在最新一条', () => {
  const dispatches = [d('d1'), d('d2')]
  const executions = [e('d1', 90, 100), e('d2', 168_000, 200_000)]
  assert.equal(sessionNoteOf({ dispatch: dispatches[0]!, dispatches, executions, participants: [p()] }), undefined)
  assert.deepEqual(sessionNoteOf({ dispatch: dispatches[1]!, dispatches, executions, participants: [p()] }), { kind: 'long', text: '会话较长 · 84%', title: '上下文占用 168,000 / 200,000 token', busy: false })
  assert.equal(contextTitleOf(1000, 2000), '上下文占用 1,000 / 2,000 token')
})

test('没到阈值 / CLI 不报：不提示', () => {
  const dispatches = [d('d1')]
  assert.equal(sessionNoteOf({ dispatch: dispatches[0]!, dispatches, executions: [e('d1', 79, 100)], participants: [p()] }), undefined)
  assert.equal(sessionNoteOf({ dispatch: dispatches[0]!, dispatches, executions: [e('d1')], participants: [p()] }), undefined)
})

test('在飞：按钮置灰（busy）', () => {
  const dispatches = [d('d1', { state: 'submitted' })]
  const note = sessionNoteOf({ dispatch: dispatches[0]!, dispatches, executions: [e('d1', 90, 100)], participants: [p()] })
  assert.equal(note?.kind === 'long' && note.busy, true)
})

test('摘要在写 → 正在写交接摘要；请求待生效 → pending；已消费 / 已撤销 → 不再 pending', () => {
  const writing = [d('d1', { purpose: 'session_summary', state: 'submitted' })]
  assert.equal(sessionNoteOf({ dispatch: writing[0]!, dispatches: writing, executions: [], participants: [p()] })?.kind, 'writing')
  const rotation = { summary_dispatch_id: 'd1', requested_at: 1 }
  const settled = [d('d1', { purpose: 'session_summary' })]
  assert.equal(sessionNoteOf({ dispatch: settled[0]!, dispatches: settled, executions: [], participants: [p({ session_rotation: rotation })] })?.kind, 'pending')
  assert.equal(sessionNoteOf({ dispatch: settled[0]!, dispatches: settled, executions: [], participants: [p({ session_rotation: { ...rotation, voided_at: 2 } })] }), undefined)
  const consumed = [...settled, d('d2', { session_summary_of: 'd1' })]
  assert.equal(sessionNoteOf({ dispatch: consumed[1]!, dispatches: consumed, executions: [], participants: [p({ session_rotation: rotation })] }), undefined)
})

test('结局句：失败 / 停止 / 结果未知 / 原会话不可用；成功与普通派工没有', () => {
  const sum = (extra: Partial<Dispatch>) => d('d1', { purpose: 'session_summary', ...extra })
  assert.equal(summaryOutcomeOf(sum({ state: 'failed', failure_code: 'protocol' }), undefined, '协议错误'), '未换会话：写交接摘要失败（协议错误）')
  assert.equal(summaryOutcomeOf(sum({ state: 'failed', failure_code: 'session_unavailable' }), undefined, 'x'), '未换会话：原会话不可用，写不了摘要')
  assert.equal(summaryOutcomeOf(sum({ state: 'failed', failure_code: 'delivery_unknown' }), undefined, 'x'), '未换会话：写交接摘要的结果未知')
  assert.equal(summaryOutcomeOf(sum({}), { observed_state: 'stopped' }, undefined), '未换会话：写交接摘要时被停止')
  assert.equal(summaryOutcomeOf(sum({}), { observed_state: 'interrupted' }, undefined), '未换会话：写交接摘要的结果未知')
  assert.equal(summaryOutcomeOf(sum({}), { observed_state: 'completed' }, undefined), undefined)
  assert.equal(summaryOutcomeOf(sum({ state: 'submitted' }), { observed_state: 'running' }, undefined), undefined)
  assert.equal(summaryOutcomeOf(d('d1', { state: 'failed' }), undefined, 'x'), undefined)
})
