/**
 * F005 T024 / DR-001 / DR-004 / UX-001 / UX-003 / AC-005 / AC-011 — 派生提醒（design §4 派生规则表）。
 *
 * 每类提醒一例出现 + 一例消失；`advanced` 三种成立方式；固定排序；`source_key` 形状；历史派工（没有 host_tools_available）不回填 member_done；
 * 文案不含「自动执行」。只读快照、纯函数。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { advanced, attentionItems, taskList } from '../src/index.ts'
import type { AttentionItem, CoordinatorCall, CoreSnapshot, Dispatch, ExecutionRef, HandoffSuggestion } from '../src/index.ts'

const t = (min: number) => new Date(Date.UTC(2026, 8, 25, 8, min)).toISOString()
const NOW = Date.UTC(2026, 8, 25, 9, 0)

function snapshot(parts: Partial<CoreSnapshot> = {}): CoreSnapshot {
  return {
    tasks: [{ task_id: 'task', goal: 'g', lifecycle: 'open', created_at: t(0), updated_at: t(0) } as never],
    rooms: [{ room_id: 'r', task_id: 'task', title: 'r', state: 'active', created_at: t(0) } as never],
    participants: [], messages: [], dispatches: [], executions: [], operations: [], ...parts,
  }
}
const dispatch = (id: string, over: Partial<Dispatch> = {}): Dispatch => ({
  dispatch_id: id, room_id: 'r', task_id: 'task', origin: 'user', target_participant_id: `par-${id}`, combo_snapshot: { combo_ref: 'codex/x/y/z', combo_label: 'Codex' },
  instruction: 'i', context_sources: [], adoption: 'pending', state: 'settled', idempotency_key: id, created_at: t(1), submitted_at: t(2), settled_at: t(3), ...over,
})
const exec = (d: string, over: Partial<ExecutionRef> = {}): ExecutionRef => ({
  execution_id: `exe-${d}`, dispatch_id: d, sequence: 1, executor_id: 'codex', runtime_id: 'local', executor_session_id: `ses-${d}`, observed_state: 'completed',
  cold_start: true, last_observed_at: t(3), host_tools_available: ['handoff'], ...over,
})
const suggestion = (d: string, seq: number, verdict: HandoffSuggestion['verdict'], args: Record<string, unknown>, codes: string[] = []): HandoffSuggestion => ({
  id: `hs-${d}-${seq}`, dispatch_id: d, execution_id: `exe-${d}`, call_seq: seq, args, verdict, reasons: codes.map(code => ({ code, text: code })), observed_via: 'callback', created_at: t(2),
})
const call = (id: string, over: Partial<CoordinatorCall>): CoordinatorCall => ({
  id, room_id: 'r', task_id: 'task', trigger: 'user_asked', initiated_by: 'user', carrier_combo_ref: 'dsh-native/d/m/', collab_meta_snapshot_id: 'cms', suggestion_ids: [],
  input_fields: ['system_prompt'], outcome: 'failed', created_at: t(10), ...over,
})
const codes = (items: readonly AttentionItem[]) => items.map(i => `${i.code}@${i.sourceKey}`)

test('member_done_no_suggestion：settled、无建议、不属并行组；推进 / 被协调者接手即消失；handoff 不可用时注明原因', () => {
  const d = dispatch('p')
  const base = snapshot({ dispatches: [d], executions: [exec('p', { host_tools_available: [], host_tools_unavailable_reason: 'session_predates' })] })
  const [item] = attentionItems(base, NOW)
  assert.deepEqual([item?.code, item?.sourceKey, item?.ref], ['member_done_no_suggestion', 'done:p', { kind: 'dispatch', id: 'p' }])
  assert.match(item!.summary, /handoff 可用之前/u)
  const later = snapshot({ ...base, dispatches: [d, dispatch('q', { created_at: t(5), submitted_at: t(6), state: 'submitted', settled_at: undefined })], executions: base.executions })
  assert.equal(attentionItems(later, NOW).some(i => i.sourceKey === 'done:p'), false, '同 Task 有更晚的提交 → advanced')
  assert.equal(attentionItems({ ...base, coordinatorCalls: [call('c', { subject_dispatch_id: 'p', outcome: 'recommended' })] }, NOW).some(i => i.sourceKey === 'done:p'), false)
  assert.equal(attentionItems({ ...base, tasks: [{ ...base.tasks[0]!, lifecycle: 'closed' } as never] }, NOW).length, 0, 'Task 关闭 → advanced')
  assert.equal(attentionItems({ ...base, rooms: [{ ...base.rooms[0]!, state: 'ended' }] }, NOW).length, 0, 'Room 结束 → advanced')
})

test('F007 IR-005：stub_unavailable（桩预检失败）的 member_done_no_suggestion 注明「未能挂上 handoff 工具」', () => {
  const s = snapshot({ dispatches: [dispatch('p')], executions: [exec('p', { host_tools_available: [], host_tools_unavailable_reason: 'stub_unavailable' })] })
  const [item] = attentionItems(s, NOW)
  assert.equal(item?.code, 'member_done_no_suggestion')
  assert.match(item!.summary, /本次执行未能挂上 handoff 工具/u)
})

test('历史派工（F005 之前交付，执行没有 host_tools_available）不回填 member_done_*', () => {
  const s = snapshot({ dispatches: [dispatch('old')], executions: [exec('old', { host_tools_available: undefined })] })
  assert.deepEqual(attentionItems(s, NOW), [])
})

test('member_done_nothing_next：最后一条 accepted 是 done；有合法建议（推荐已落）或情形 ④ 时不出 member_done', () => {
  const d = dispatch('p')
  const done = snapshot({ dispatches: [d], executions: [exec('p')], handoffSuggestions: [suggestion('p', 1, 'accepted', { action: 'done', reason: 'r' })] })
  assert.deepEqual(codes(attentionItems(done, NOW)), ['member_done_nothing_next@done:p'])
  const rec = dispatch('rec', { origin: 'member_recommended', parent_dispatch_id: 'p', state: 'proposed', submitted_at: undefined, settled_at: undefined, created_at: t(4) })
  const landed = snapshot({ dispatches: [d, rec], executions: [exec('p')], handoffSuggestions: [suggestion('p', 1, 'accepted', { action: 'next_member', reason: 'r' })] })
  assert.deepEqual(codes(attentionItems(landed, NOW)), ['recommendation_pending@rec:rec'])
  const quota = snapshot({ dispatches: [d], executions: [exec('p')], handoffSuggestions: [suggestion('p', 1, 'rejected', { action: 'next_member', reason: 'r' }, ['quota_exhausted'])] })
  assert.deepEqual(attentionItems(quota, NOW), [], '情形 ④：由 coordinator_* 呈现')
})

test('排期：未到点且未顺延 → 无提醒；到点且检查过 → schedule_due（key 带 not_before）；顺延 → schedule_postponed', () => {
  const rec = (over: Partial<Dispatch>) => dispatch('rec', { origin: 'member_recommended', state: 'proposed', submitted_at: undefined, settled_at: undefined, not_before: t(50), ...over })
  assert.deepEqual(attentionItems(snapshot({ dispatches: [rec({})] }), NOW), [])
  const due = attentionItems(snapshot({ dispatches: [rec({ not_before: t(30), schedule_check: { at: t(31), result: 'unreadable' } })] }), NOW)
  assert.deepEqual(codes(due), [`schedule_due@due:rec:${t(30)}`])
  assert.match(due[0]!.summary, /读不出/u)
  const post = attentionItems(snapshot({ dispatches: [rec({ not_before: t(80), postponed_from: t(30), schedule_check: { at: t(31), result: 'postponed' } })] }), NOW)
  assert.deepEqual(codes(post), [`schedule_postponed@postponed:rec:${t(30)}`])
})

test('协调调用：conflict 失败 → suggestions_conflict；其余失败 → coordinator_failed；no_next_step → coordinator_nothing_next；同 Room 更晚的成功调用让失败消失', () => {
  const calls = [
    call('c1', { trigger: 'conflict', group_id: 'g', outcome: 'failed', failure_reason: 'timeout', created_at: t(10) }),
    call('c2', { outcome: 'failed', failure_reason: 'llm_unavailable', created_at: t(11) }),
    call('c3', { outcome: 'no_next_step', created_at: t(12) }),
  ]
  const items = attentionItems(snapshot({ coordinatorCalls: calls }), NOW)
  assert.deepEqual(codes(items), ['coordinator_nothing_next@coord:c3'], '更晚的 no_next_step 让两条失败消失')
  const only = attentionItems(snapshot({ coordinatorCalls: calls.slice(0, 2) }), NOW)
  assert.deepEqual(codes(only), ['suggestions_conflict@conflict:g', 'coordinator_failed@coord:c2'])
  assert.deepEqual(only[0]!.ref, { kind: 'coordinator_call', id: 'c1' })
})

test('并行组汇总：全部终态、至少一个 settled、K = 0 → done:<group>；组内还有成员在跑 → 不出', () => {
  const a = dispatch('a', { source_message_id: 'g', created_at: t(1) })
  const b = dispatch('b', { source_message_id: 'g', created_at: t(1), state: 'failed' })
  const s = snapshot({ dispatches: [a, b], executions: [exec('a'), exec('b')] })
  assert.deepEqual(codes(attentionItems(s, NOW)), ['failed@failed:b', 'member_done_no_suggestion@done:g'])
  const running = snapshot({ dispatches: [a, { ...b, state: 'submitted', settled_at: undefined }], executions: [exec('a'), exec('b', { observed_state: 'running' })] })
  assert.equal(attentionItems(running, NOW).some(i => i.sourceKey === 'done:g'), false)
})

test('固定排序：F003 三类在前（审批 > 未知 > 失败），再按 schedule_due > recommendation_pending > … > schedule_postponed；文案不含「自动执行」', () => {
  const s = snapshot({
    dispatches: [
      dispatch('ap', { state: 'submitted', settled_at: undefined }), dispatch('fl', { state: 'failed' }),
      dispatch('rp', { origin: 'member_recommended', state: 'proposed', submitted_at: undefined, settled_at: undefined }),
      dispatch('dn', { created_at: t(18), submitted_at: t(19), settled_at: t(20) }),
    ],
    executions: [exec('ap', { observed_state: 'waiting_approval' }), exec('dn')],
    coordinatorCalls: [call('cf', { outcome: 'failed', created_at: t(21) })],
  })
  const items = attentionItems(s, NOW)
  assert.deepEqual(items.map(i => i.code), ['waiting_approval', 'failed', 'recommendation_pending', 'coordinator_failed', 'member_done_no_suggestion'])
  for (const i of items) assert.equal(i.summary.includes('自动执行'), false)
})

test('任务列表：needsAttention = 提醒非空；attentionDispatchId 取第一条的关联派工，第一条是协调调用时留空；proposed 不改变状态', () => {
  const rec = dispatch('rp', { origin: 'member_recommended', state: 'proposed', submitted_at: undefined, settled_at: undefined })
  const withRec = taskList(snapshot({ dispatches: [dispatch('d', { state: 'settled' }), rec], executions: [exec('d', { host_tools_available: undefined })] }), NOW)[0]!
  assert.deepEqual([withRec.status, withRec.needsAttention, withRec.attentionDispatchId], ['completed', true, 'rp'], 'proposed 不算在飞、不改状态')
  const callOnly = taskList(snapshot({ coordinatorCalls: [call('c', { outcome: 'failed' })] }), NOW)[0]!
  assert.deepEqual([callOnly.needsAttention, callOnly.attentionDispatchId], [true, undefined])
  const callFirst = taskList(snapshot({
    dispatches: [dispatch('dn', { created_at: t(18), submitted_at: t(19), settled_at: t(20) })], executions: [exec('dn')],
    coordinatorCalls: [call('c', { outcome: 'failed', created_at: t(21) })],
  }), NOW)[0]!
  assert.deepEqual([callFirst.needsAttention, callFirst.attentionDispatchId], [true, undefined], '第一条（coordinator_failed）没有关联派工：留空，不硬塞后面的 done:dn')
  assert.equal(advanced(snapshot({ dispatches: [dispatch('x', { submitted_at: t(20) })] }), { room_id: 'r' }, t(10)), true)
})

test('F005-CODE-022：组级提醒的其余形态——全员 done → nothing_next；整组 ④ 不出汇总；协调者接手后消失；作用域推进后消失', () => {
  const a = dispatch('a', { source_message_id: 'g', created_at: t(1) })
  const b = dispatch('b', { source_message_id: 'g', created_at: t(1) })
  const doneBoth = snapshot({ dispatches: [a, b], executions: [exec('a'), exec('b')], handoffSuggestions: [suggestion('a', 1, 'accepted', { action: 'done', reason: 'r' }), suggestion('b', 1, 'accepted', { action: 'done', reason: 'r' })] })
  assert.deepEqual(codes(attentionItems(doneBoth, NOW)), ['member_done_nothing_next@done:g'])
  const quota = snapshot({ dispatches: [a, b], executions: [exec('a'), exec('b')], handoffSuggestions: [suggestion('a', 1, 'rejected', { action: 'next_member', reason: 'r' }, ['quota_exhausted']), suggestion('b', 1, 'lapsed', { action: 'next_member', reason: 'r' }, ['no_reset_time'])] })
  assert.deepEqual(attentionItems(quota, NOW), [], '整组 ④：由 coordinator_* 呈现')
  const plain = snapshot({ dispatches: [a, b], executions: [exec('a'), exec('b')] })
  assert.deepEqual(attentionItems({ ...plain, coordinatorCalls: [call('c', { subject_dispatch_id: 'a', outcome: 'no_next_step', created_at: t(2) })] }, NOW).map(i => i.code), ['coordinator_nothing_next'], '协调者接手：组汇总消失')
  const advancedLater = snapshot({ ...plain, dispatches: [a, b, dispatch('z', { created_at: t(8), submitted_at: t(9), state: 'submitted', settled_at: undefined })] })
  assert.equal(attentionItems(advancedLater, NOW).some(i => i.sourceKey === 'done:g'), false)
})

test('F033 T038：讨论派工完成未给建议 / 给了 done → 弱提醒 member_done_discussion，排在全部提醒末尾；任务不标需要介入、不计数', () => {
  const p = dispatch('p', { mode: 'discuss' })
  for (const handoffSuggestions of [[], [suggestion('p', 1, 'accepted', { action: 'done', reason: 'r' })]]) {
    const s = snapshot({ dispatches: [p], executions: [exec('p')], handoffSuggestions })
    assert.deepEqual(codes(attentionItems(s, NOW)), ['member_done_discussion@done:p'])
    const row = taskList(s, NOW)[0]!
    assert.deepEqual([row.needsAttention, row.attentionCount, row.attentionDispatchId], [false, 0, undefined])
  }
  const failed = dispatch('fl', { state: 'failed', target_participant_id: 'par-fl', created_at: t(0), submitted_at: undefined, settled_at: undefined })
  const mixed = snapshot({ dispatches: [p, failed], executions: [exec('p')] })
  assert.deepEqual(attentionItems(mixed, NOW).map(i => i.code), ['failed', 'member_done_discussion'], '弱提醒排末尾')
})

test('F033 T038：检视派工结束而没有结论（未调 handoff / 建议被拒）→ 强提醒 verify_no_verdict，计入需要介入', () => {
  const v = dispatch('v', { mode: 'verify', subject_dispatch_id: 'x' })
  const s = snapshot({ dispatches: [v], executions: [exec('v')] })
  const [item] = attentionItems(s, NOW)
  assert.deepEqual([item?.code, item?.sourceKey], ['verify_no_verdict', 'done:v'])
  assert.match(item!.summary, /未给结论/u)
  const row = taskList(s, NOW)[0]!
  assert.deepEqual([row.needsAttention, row.attentionCount, row.attentionDispatchId], [true, 1, 'v'])
  const rejected = snapshot({ dispatches: [v], executions: [exec('v')], handoffSuggestions: [suggestion('v', 1, 'rejected', { action: 'next_member', reason: 'r' }, ['edge_not_allowed'])] })
  assert.deepEqual(codes(attentionItems(rejected, NOW)), ['verify_no_verdict@done:v'])
  const passed = snapshot({ dispatches: [v], executions: [exec('v')], handoffSuggestions: [suggestion('v', 1, 'accepted', { action: 'done', reason: '通过' })] })
  assert.deepEqual(codes(attentionItems(passed, NOW)), ['member_done_nothing_next@done:v'], '通过 = done，沿用无需下一步')
})

test('F033 T038：F003 时期无 mode 的派工不出 member_done_discussion / verify_no_verdict（历史不回填）', () => {
  const s = snapshot({ dispatches: [dispatch('old')], executions: [exec('old', { host_tools_available: undefined })] })
  assert.deepEqual(attentionItems(s, NOW), [])
})

test('F033 FR-018：确认过的失败不再出「执行失败或中断」提醒；未确认的照旧', () => {
  const failed = dispatch('f', { state: 'failed', failure_code: 'missing_source', submitted_at: undefined })
  assert.deepEqual(attentionItems(snapshot({ dispatches: [failed] }), NOW).map(i => i.code), ['failed'])
  assert.deepEqual(attentionItems(snapshot({ dispatches: [{ ...failed, failure_acknowledged_at: t(5) }] }), NOW).filter(i => i.code === 'failed'), [])
})

test('F008 UX-003：成员在等对提问的作答 → Attention「<成员> 在等你回答」，与「等待审批」同档、紧随其后；任务列表状态 waiting_input；作答后消失', () => {
  const s = snapshot({
    dispatches: [
      dispatch('ap', { state: 'submitted', settled_at: undefined }), dispatch('wi', { state: 'submitted', settled_at: undefined }),
      dispatch('fl', { state: 'failed' }),
    ],
    executions: [exec('ap', { observed_state: 'waiting_approval' }), exec('wi', { observed_state: 'waiting_input' })],
  })
  const items = attentionItems(s, NOW)
  assert.deepEqual(items.map(i => i.code), ['waiting_approval', 'waiting_input', 'failed'])
  const input = items.find(i => i.code === 'waiting_input')
  assert.deepEqual([input?.sourceKey, input?.ref], ['waiting_input:wi', { kind: 'dispatch', id: 'wi' }])
  assert.match(input!.summary, /在等你回答$/u)
  const onlyInput = snapshot({ dispatches: [dispatch('wi', { state: 'submitted', settled_at: undefined })], executions: [exec('wi', { observed_state: 'waiting_input' })] })
  const row = taskList(onlyInput, NOW)[0]!
  assert.deepEqual([row.status, row.needsAttention, row.attentionDispatchId], ['waiting_input', true, 'wi'])
  const answered = snapshot({ dispatches: [dispatch('wi', { state: 'submitted', settled_at: undefined })], executions: [exec('wi', { observed_state: 'running' })] })
  assert.equal(attentionItems(answered, NOW).some(i => i.code === 'waiting_input'), false)
  assert.equal(taskList(answered, NOW)[0]!.status, 'running')
})

test('BUG-20261017017：用户停止的派工不写「未给结论」，写明已停止；提醒码不变', () => {
  const v = dispatch('v', { mode: 'verify', subject_dispatch_id: 'x' })
  const [item] = attentionItems(snapshot({ dispatches: [v], executions: [exec('v', { observed_state: 'stopped' })] }), NOW)
  assert.equal(item?.code, 'verify_no_verdict')
  assert.match(item!.summary, /已停止，检视未完成/u)
  assert.doesNotMatch(item!.summary, /未给结论/u)
  const d = dispatch('d', { mode: 'implement' })
  const [impl] = attentionItems(snapshot({ dispatches: [d], executions: [exec('d', { observed_state: 'stopped' })] }), NOW)
  assert.equal(impl?.code, 'member_done_no_suggestion')
  assert.match(impl!.summary, /已停止，等你决定下一步/u)
})

test('F014-CODE-012：摘要派工不顶掉同成员更早的未确认失败；摘要失败本身不产生提醒', () => {
  const same = { target_participant_id: 'par-m' }
  const failed = dispatch('f', { ...same, state: 'failed', failure_code: 'protocol', created_at: t(1), settled_at: t(2) })
  const summary = dispatch('s', { ...same, purpose: 'session_summary', state: 'settled', created_at: t(5), submitted_at: t(5), settled_at: t(6) })
  const base = [exec('f'), exec('s')]
  assert.deepEqual(codes(attentionItems(snapshot({ dispatches: [failed, summary], executions: base }), NOW)), codes(attentionItems(snapshot({ dispatches: [failed], executions: [exec('f')] }), NOW)), '有摘要与没有摘要，提醒一样')
  assert.ok(attentionItems(snapshot({ dispatches: [failed], executions: [exec('f')] }), NOW).length > 0, '对照：失败确实产生提醒')
  const summaryFailed = dispatch('s', { purpose: 'session_summary', state: 'failed', failure_code: 'protocol', created_at: t(5), settled_at: t(6) })
  assert.deepEqual(attentionItems(snapshot({ dispatches: [summaryFailed], executions: [exec('s')] }), NOW), [])
})

test('F014-CODE-009：摘要派工结算不产生「已完成」提醒（doneItems 经谓词）', () => {
  const summary = dispatch('s', { purpose: 'session_summary', state: 'settled' })
  assert.equal(attentionItems(snapshot({ dispatches: [summary], executions: [exec('s')] }), NOW).some(i => i.sourceKey === 'done:s'), false)
  assert.equal(attentionItems(snapshot({ dispatches: [dispatch('n')], executions: [exec('n')] }), NOW).some(i => i.sourceKey === 'done:n'), true, '对照')
})

test('F014-CODE-012：任务列表状态的选取同样跳过摘要派工（摘要不顶掉更早的失败）', () => {
  const task = { task_id: 'task', goal: 'g', lifecycle: 'active', created_at: t(0) } as never
  const room = { room_id: 'r', task_id: 'task', title: 't', state: 'active', created_at: t(0) } as never
  const same = { target_participant_id: 'par-m' }
  const failed = dispatch('f', { ...same, state: 'failed', failure_code: 'protocol', created_at: t(1), settled_at: t(2) })
  const summary = dispatch('s', { ...same, purpose: 'session_summary', state: 'settled', created_at: t(5), submitted_at: t(5), settled_at: t(6) })
  const statusOf = (dispatches: readonly Dispatch[]) => taskList(snapshot({ tasks: [task], rooms: [room], dispatches, executions: [exec('f'), exec('s')] }), NOW)[0]?.status
  assert.equal(statusOf([failed]), 'failed', '对照')
  assert.equal(statusOf([failed, summary]), 'failed')
})

test('F014-CODE-019：在飞的摘要照常计入——等审批有提醒，任务状态不写已完成', () => {
  const same = { target_participant_id: 'par-m' }
  const done = dispatch('d', { ...same, state: 'settled', created_at: t(1), submitted_at: t(1), settled_at: t(2) })
  const waiting = dispatch('s', { ...same, purpose: 'session_summary', state: 'submitted', created_at: t(5), submitted_at: t(5), settled_at: undefined })
  const dispatches = [done, waiting]
  const executions = [exec('d'), exec('s', { observed_state: 'waiting_approval' })]
  assert.equal(taskList(snapshot({ dispatches, executions }), NOW)[0]?.status, 'waiting_approval')
  assert.ok(attentionItems(snapshot({ dispatches, executions }), NOW).some(i => i.sourceKey.includes('s')), '等审批要有提醒')
  assert.notEqual(taskList(snapshot({ dispatches, executions: [exec('d'), exec('s', { observed_state: 'running' })] }), NOW)[0]?.status, 'completed', '运行中不写已完成')
})

// BUG-20261031004：作用域不再打开时，未确认的 failed 与 unknown 一并收起；用户确认前的事实不变，重新打开后照常回来。
for (const [name, over] of [
  ['Task 关闭', { tasks: [{ task_id: 'task', goal: 'g', lifecycle: 'closed', created_at: t(0), updated_at: t(0) } as never] }],
  ['Task 归档', { tasks: [{ task_id: 'task', goal: 'g', lifecycle: 'archived', created_at: t(0), updated_at: t(0) } as never] }],
  ['Room 结束', { rooms: [{ room_id: 'r', task_id: 'task', title: 'r', state: 'ended', created_at: t(0) } as never] }],
] as const) {
  test(`BUG-20261031004：${name}后 failed / unknown 收起，打开时仍在（正对照）`, () => {
    const failed = { dispatches: [dispatch('f', { state: 'failed', settled_at: undefined })], executions: [exec('f', { observed_state: 'failed' })] }
    const unknown = { dispatches: [dispatch('u', { state: 'submitted', settled_at: undefined })], executions: [exec('u', { observed_state: 'unknown' })] }
    assert.deepEqual(codes(attentionItems(snapshot(failed), NOW)), ['failed@failed:f'], '打开时 failed 在')
    assert.deepEqual(codes(attentionItems(snapshot(unknown), NOW)), ['unknown@unknown:u'], '打开时 unknown 在')
    assert.deepEqual(codes(attentionItems(snapshot({ ...failed, ...over }), NOW)), [])
    assert.deepEqual(codes(attentionItems(snapshot({ ...unknown, ...over }), NOW)), [])
  })
}

test('BUG-20261031004：任务关闭后仍在等审批 / 等回答的不收起（先停再关之后还在，说明成员可能真在等）', () => {
  const closed = { tasks: [{ task_id: 'task', goal: 'g', lifecycle: 'closed', created_at: t(0), updated_at: t(0) } as never] }
  for (const [state, code] of [['waiting_approval', 'waiting_approval'], ['waiting_input', 'waiting_input']] as const) {
    const items = attentionItems(snapshot({ ...closed, dispatches: [dispatch('w', { state: 'submitted', settled_at: undefined })], executions: [exec('w', { observed_state: state })] }), NOW)
    assert.deepEqual(codes(items), [`${code}@${code}:w`])
  }
})

test('BUG-20261031004：任务列表的计数跟随收起，状态事实不改', () => {
  const closed = { tasks: [{ task_id: 'task', goal: 'g', lifecycle: 'closed', created_at: t(0), updated_at: t(0) } as never] }
  const [row] = taskList(snapshot({ ...closed, dispatches: [dispatch('f', { state: 'failed', settled_at: undefined })], executions: [exec('f', { observed_state: 'failed' })] }), NOW)
  assert.equal(row?.attentionCount, 0)
  assert.equal(row?.needsAttention, false)
  assert.equal(row?.status, 'failed', '派工失败的事实不因关闭改写')
})
