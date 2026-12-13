/**
 * F009 T017 / FR-003 / FR-005 / AC-003 — 提醒行与排期行模型：F005 `ATTENTION_CODES` 全部 11 类逐类给出呈现位置、文案与动作；
 * 排期与到点文案不含「自动执行」「自动提交」（F005 UX-003）；协调入口带对应 reason / about（T018 的数据侧）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { attentionRowOf, scheduledRowOf } from '../src/client/views/task/attention-rows.ts'

const T = '2026-09-26T08:00:00.000Z'
/** 当天的时刻（本地时区）：同一天只显示 HH:MM（跨天带日期见 CODE-015 用例）。 */
const TODAY_1420 = new Date(new Date().setHours(14, 20, 0, 0)).toISOString()
const item = (code: string, over: Record<string, unknown> = {}) => ({ code, sourceKey: `${code}:x`, at: T, roomId: 'r', taskId: 't', ref: { kind: 'dispatch', id: 'D1' }, summary: `摘要 ${code}`, ...over }) as never
const d = (over: Record<string, unknown> = {}) => ({
  dispatch_id: 'D1', room_id: 'r', origin: 'member_recommended', state: 'proposed', combo_snapshot: { combo_label: 'Codex · gpt-5-codex medium' }, created_at: T, instruction: 'x',
  not_before: TODAY_1420, ...over,
}) as never
const call = (over: Record<string, unknown> = {}) => ({ id: 'C1', room_id: 'r', trigger: 'user_asked', initiated_by: 'user', carrier_combo_ref: 'dsh-native/deepseek/deepseek-v4/', outcome: 'failed', failure_reason: 'no_tool_call', created_at: T, ...over })
const ctx = (over: Record<string, unknown> = {}) => ({ dispatches: [d()], coordinatorCalls: [call()], ...over }) as never
const kinds = (row: { actions: readonly { action: { kind: string } }[] }) => row.actions.map(a => a.action.kind)

test('F003 三类：呈现在派工行（审批卡 / 状态未知 / 执行失败），执行失败给「派工」', () => {
  assert.equal(attentionRowOf(item('waiting_approval'), ctx()).placement, 'dispatch')
  assert.equal(attentionRowOf(item('unknown'), ctx()).placement, 'dispatch')
  const failed = attentionRowOf(item('failed'), ctx())
  assert.deepEqual([failed.placement, kinds(failed)], ['dispatch', ['compose']])
})

test('recommendation_pending：呈现为推荐卡', () => {
  assert.equal(attentionRowOf(item('recommendation_pending'), ctx()).placement, 'card')
})

test('schedule_due（recovered）：「额度已恢复，确认提交这条派工」，动作 提交 / 算了', () => {
  const row = attentionRowOf(item('schedule_due'), ctx({ dispatches: [d({ schedule_check: { at: T, result: 'recovered' } })] }))
  assert.deepEqual([row.placement, row.text, kinds(row)], ['row', '额度已恢复，确认提交这条派工', ['confirm', 'cancel_schedule']])
  assert.deepEqual(row.actions.map(a => a.label), ['提交', '算了'])
})

test('schedule_due（unreadable）：注明「额度读不出，由你判断」，多一个 quota_replan 的协调入口（about = 该派工）', () => {
  const row = attentionRowOf(item('schedule_due'), ctx({ dispatches: [d({ schedule_check: { at: T, result: 'unreadable' } })] }))
  assert.equal(row.note, '额度读不出，由你判断')
  assert.deepEqual(kinds(row), ['confirm', 'cancel_schedule', 'ask'])
  const ask = row.actions[2]!.action as { reason: string; about: string; roomId: string }
  assert.deepEqual([ask.reason, ask.about, ask.roomId], ['quota_replan', 'D1', 'r'])
})

test('schedule_postponed：「额度尚未恢复，已顺延到 HH:mm」，动作只有取消', () => {
  const row = attentionRowOf(item('schedule_postponed'), ctx({ dispatches: [d({ postponed_from: T })] }))
  assert.match(row.text, /^额度尚未恢复，已顺延到 \d{2}:\d{2}$/u)
  assert.deepEqual(kinds(row), ['cancel_schedule'])
})

test('member_done_no_suggestion：退化行（沿用派生文案，含 handoff 不可用原因），动作 派工 / 请协调者分析（no_suggestion，about = 父派工）', () => {
  const row = attentionRowOf(item('member_done_no_suggestion', { summary: 'Codex · gpt-5-codex medium 已完成，等你决定下一步（本次执行 CLI 未接受 handoff）' }), ctx())
  assert.match(row.text, /未接受 handoff/u)
  assert.deepEqual(kinds(row), ['compose', 'ask'])
  assert.deepEqual([(row.actions[1]!.action as { reason: string }).reason, (row.actions[1]!.action as { about: string }).about], ['no_suggestion', 'D1'])
})

test('BUG-20261211005：成员与协调者的无需下一步是完成说明，不提供派工动作', () => {
  const member = attentionRowOf(item('member_done_nothing_next'), ctx())
  assert.equal(member.completion, true)
  assert.deepEqual(kinds(member), [])
  const coord = attentionRowOf(item('coordinator_nothing_next', { ref: { kind: 'coordinator_call', id: 'C1' } }), ctx({ coordinatorCalls: [call({ outcome: 'no_next_step' })] }))
  assert.equal(coord.text, '协调 · 由 dsh · deepseek · deepseek-v4 分析：无需下一步')
  assert.equal(coord.completion, true)
  assert.deepEqual(kinds(coord), [])
})

test('suggestions_conflict：协调入口 reason = user_asked；coordinator_failed：沿用失败那次的 trigger', () => {
  const conflict = attentionRowOf(item('suggestions_conflict', { ref: { kind: 'coordinator_call', id: 'C1' } }), ctx({ coordinatorCalls: [call({ trigger: 'conflict', subject_dispatch_id: 'D1' })] }))
  assert.equal((conflict.actions.find(a => a.action.kind === 'ask')!.action as { reason: string }).reason, 'user_asked')
  for (const trigger of ['no_suggestion', 'quota_replan', 'user_asked'] as const) {
    const row = attentionRowOf(item('coordinator_failed', { ref: { kind: 'coordinator_call', id: 'C1' } }), ctx({ coordinatorCalls: [call({ trigger, subject_dispatch_id: 'D1' })] }))
    const ask = row.actions.find(a => a.action.kind === 'ask')!.action as { reason: string; about?: string }
    assert.equal(ask.reason, trigger, trigger)
    if (trigger !== 'user_asked') assert.equal(ask.about, 'D1')
  }
  // 需要 about 的 trigger 却没有被协调对象 → 退回 user_asked（服务端对缺 about 的 no_suggestion / quota_replan 会拒绝）
  const orphan = attentionRowOf(item('coordinator_failed', { ref: { kind: 'coordinator_call', id: 'C1' } }), ctx({ coordinatorCalls: [call({ trigger: 'no_suggestion' })] }))
  assert.equal((orphan.actions.find(a => a.action.kind === 'ask')!.action as { reason: string }).reason, 'user_asked')
})

test('12 类都有映射（F008 追加 waiting_input）；任何行的文案与注释都不含「自动执行」「自动提交」', () => {
  const codes = ['waiting_approval', 'waiting_input', 'unknown', 'failed', 'schedule_due', 'recommendation_pending', 'suggestions_conflict', 'coordinator_failed', 'member_done_no_suggestion', 'member_done_nothing_next', 'coordinator_nothing_next', 'schedule_postponed']
  for (const code of codes) {
    const row = attentionRowOf(item(code, code.startsWith('coord') || code === 'suggestions_conflict' ? { ref: { kind: 'coordinator_call', id: 'C1' } } : {}), ctx({ dispatches: [d({ schedule_check: { at: T, result: 'recovered' }, postponed_from: T })] }))
    assert.ok(row.text.length > 0, code)
    assert.doesNotMatch(`${row.text}${row.note ?? ''}`, /自动执行|自动提交/u, code)
  }
})

test('已排期（未到点、无提醒）：「已排期 · 等 <组合> 额度 HH:mm 恢复后提交」，动作只有取消', () => {
  const row = scheduledRowOf(d())
  assert.match(row.text, /^已排期 · 等 Codex · gpt-5-codex medium 额度 \d{2}:\d{2} 恢复后提交$/u)
  assert.deepEqual(kinds(row), ['cancel_schedule'])
  assert.doesNotMatch(row.text, /自动/u)
})

test('F009-CODE-014：coordinator_nothing_next 的载体用组合清单取显示名，不显示原始 combo_ref', () => {
  const ref = 'codex/cli-login/gpt-5-codex/medium'
  const row = attentionRowOf(item('coordinator_nothing_next', { ref: { kind: 'coordinator_call', id: 'C1' } }),
    ctx({ coordinatorCalls: [call({ outcome: 'no_next_step', carrier_combo_ref: ref })], combos: [{ comboRef: ref, comboLabel: 'Codex · gpt-5-codex medium' }] }))
  assert.equal(row.text, '协调 · 由 Codex · gpt-5-codex medium 分析：无需下一步')
})

test('F009-CODE-015：排期 / 顺延时刻不在今天时带日期，跨天排期不会读成今天', () => {
  const far = '2099-01-02T06:30:00.000Z'
  assert.match(scheduledRowOf(d({ not_before: far })).text, /1月2日 \d{2}:\d{2}/u)
  assert.match(attentionRowOf(item('schedule_postponed'), ctx({ dispatches: [d({ not_before: far })] })).text, /1月2日 \d{2}:\d{2}/u)
})

test('F033 T039：讨论结束是弱提醒行（weak、中性行首），检视未给结论是强提醒行；两者都给「派工」「请协调者分析」（about = 该派工）', () => {
  const weak = attentionRowOf(item('member_done_discussion', { weak: true }), ctx())
  assert.deepEqual([weak.placement, weak.weak, kinds(weak)], ['row', true, ['compose', 'ask']])
  assert.deepEqual(weak.actions.map(a => a.label), ['派工', '请协调者分析'])
  const strong = attentionRowOf(item('verify_no_verdict'), ctx())
  assert.deepEqual([strong.placement, strong.weak, kinds(strong)], ['row', undefined, ['compose', 'ask']])
  assert.deepEqual(strong.actions[1]?.action, { kind: 'ask', roomId: 'r', reason: 'no_suggestion', about: 'D1' })
})
