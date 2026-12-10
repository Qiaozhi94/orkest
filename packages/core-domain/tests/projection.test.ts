/**
 * T008 — 投影纯函数（spec FR-009 / TR-001 / TR-003 / AC-018；design §7 悬挂引用）。
 *
 * 投影只读 canonical 记录，不读 `Task.work_state`；同一份记录两次计算必须完全一致
 * （「删掉全部投影缓存后重建出同一列表与时间线」的纯函数形态）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { activityFacts, roomTimeline, taskList } from '../src/index.ts'
import type { CoreSnapshot, Dispatch, ExecutionRef, ObservedState, Operation, RoomMessage, Task } from '../src/index.ts'

const t = (s: number) => new Date(Date.UTC(2026, 8, 23, 10, 0, s)).toISOString()

function task(id: string, extra: Partial<Task> = {}): Task {
  return { task_id: id, goal: `目标 ${id}\n第二行不进标题`, lifecycle: 'open', work_state: 'idle', pinned: false, starred: false, created_at: t(0), updated_at: t(0), ...extra }
}

function dispatch(id: string, room: string, target: string, state: Dispatch['state'], at: number, extra: Partial<Dispatch> = {}): Dispatch {
  return {
    dispatch_id: id, room_id: room, task_id: `T-${room}`, origin: 'user', target_participant_id: target,
    combo_snapshot: {}, instruction: 'x', context_sources: [], adoption: 'pending', state, idempotency_key: `k-${id}`,
    created_at: t(at), ...(state === 'pending_start' ? {} : { submitted_at: t(at + 1) }),
    ...(['settled', 'failed', 'cancelled'].includes(state) ? { settled_at: t(at + 2) } : {}), ...extra,
  }
}

function exec(dispatchId: string, observed: ObservedState, at: number, extra: Partial<ExecutionRef> = {}): ExecutionRef {
  return {
    execution_id: `E-${dispatchId}`, dispatch_id: dispatchId, sequence: 1, executor_id: 'codex', runtime_id: 'local',
    executor_session_id: `S-${dispatchId}`, observed_state: observed, cold_start: true, last_observed_at: t(at), ...extra,
  }
}

function message(id: string, room: string, at: number, author = `U-${room}`): RoomMessage {
  return { message_id: id, room_id: room, seq: at, author_participant_id: author, body: 'hi', mentions: [], body_digest: 'd', created_at: t(at) }
}

/** 一个任务 + 主 Room + 用户参与者 + 若干成员，便于逐行构造派生表场景。 */
function world(room: string, dispatches: Dispatch[], executions: ExecutionRef[] = [], extra: Partial<CoreSnapshot> = {}): CoreSnapshot {
  return {
    tasks: [task(`T-${room}`)],
    rooms: [{ room_id: room, task_id: `T-${room}`, title: room, state: 'active', created_at: t(0) }],
    participants: ['U', 'P1', 'P2'].map(p => ({
      participant_id: `${p}-${room}`, room_id: room, kind: p === 'U' ? 'user' as const : 'agent' as const, state: 'active' as const, joined_at: t(0),
    })),
    messages: [], dispatches, executions, operations: [], ...extra,
  }
}

function statusOf(snapshot: CoreSnapshot) {
  const [row] = taskList(snapshot)
  assert.ok(row)
  return row
}

// ------------------------------------------------ FR-009 派生表（逐行）

test('派生表：任一 ExecutionRef waiting_approval → 等待权限，需要介入并指向该 Dispatch', () => {
  const r = statusOf(world('R', [dispatch('d1', 'R', 'P1-R', 'submitted', 1), dispatch('d2', 'R', 'P2-R', 'failed', 2)],
    [exec('d1', 'waiting_approval', 3)]))
  assert.deepEqual([r.status, r.needsAttention, r.attentionDispatchId], ['waiting_approval', true, 'd1'])
})

test('派生表：任一 ExecutionRef unknown → 状态未知（优先于执行失败）', () => {
  const r = statusOf(world('R', [dispatch('d1', 'R', 'P1-R', 'submitted', 1), dispatch('d2', 'R', 'P2-R', 'failed', 2)],
    [exec('d1', 'unknown', 3)]))
  assert.deepEqual([r.status, r.needsAttention, r.attentionDispatchId], ['unknown', true, 'd1'])
})

test('派生表：submitted 而 ExecutionRef 缺失（悬挂引用）→ 状态未知', () => {
  const r = statusOf(world('R', [dispatch('d1', 'R', 'P1-R', 'submitted', 1)]))
  assert.deepEqual([r.status, r.needsAttention, r.attentionDispatchId], ['unknown', true, 'd1'])
})

test('派生表：任一 Dispatch failed（含 interrupted / start_interrupted / unreachable）→ 执行失败 / 中断', () => {
  for (const code of ['interrupted', 'start_interrupted', 'unreachable', 'rate_limited'] as const) {
    const r = statusOf(world('R', [dispatch('d1', 'R', 'P1-R', 'failed', 1, { failure_code: code }), dispatch('d2', 'R', 'P2-R', 'pending_start', 2)]))
    assert.deepEqual([r.status, r.needsAttention, r.attentionDispatchId], ['failed', true, 'd1'], code)
  }
})

test('CODE-011：放弃后的生产形状（Dispatch failed(unreachable) + ExecutionRef 保持 unknown）→ 执行失败 / 中断，不是状态未知', () => {
  const r = statusOf(world('R', [dispatch('d1', 'R', 'P1-R', 'failed', 1, { failure_code: 'unreachable' })], [exec('d1', 'unknown', 2)]))
  assert.deepEqual([r.status, r.needsAttention, r.attentionDispatchId], ['failed', true, 'd1'])
})

test('派生表：pending_start 或 ExecutionRef starting / running → 执行中，不需要介入', () => {
  assert.equal(statusOf(world('R', [dispatch('d1', 'R', 'P1-R', 'pending_start', 1)])).status, 'running')
  for (const observed of ['starting', 'running'] as const) {
    const r = statusOf(world('R', [dispatch('d1', 'R', 'P1-R', 'submitted', 1), dispatch('d2', 'R', 'P2-R', 'settled', 2)], [exec('d1', observed, 3)]))
    assert.deepEqual([r.status, r.needsAttention, r.attentionDispatchId], ['running', false, undefined], observed)
  }
})

test('派生表：选出的 Dispatch 全部 settled → 已完成', () => {
  const r = statusOf(world('R', [dispatch('d1', 'R', 'P1-R', 'settled', 1), dispatch('d2', 'R', 'P2-R', 'settled', 2)]))
  assert.deepEqual([r.status, r.needsAttention], ['completed', false])
})

test('派生表：没有 Dispatch → 未派工', () => {
  assert.equal(statusOf(world('R', [])).status, 'not_dispatched')
})

test('派生表：成员最近一次为 cancelled、更早一次为 settled → 已完成（cancelled 不参与选取）', () => {
  const r = statusOf(world('R', [dispatch('d1', 'R', 'P1-R', 'settled', 1), dispatch('d2', 'R', 'P1-R', 'cancelled', 5)]))
  assert.equal(r.status, 'completed')
})

test('派生表：只有 cancelled → 未派工', () => {
  assert.equal(statusOf(world('R', [dispatch('d1', 'R', 'P1-R', 'cancelled', 1)])).status, 'not_dispatched')
})

test('派生表：每个成员只取最近一次——早先失败、后来成功的成员算已完成', () => {
  const r = statusOf(world('R', [dispatch('d1', 'R', 'P1-R', 'failed', 1), dispatch('d2', 'R', 'P1-R', 'settled', 5)]))
  assert.equal(r.status, 'completed')
})

test('AC-018：Task.work_state 被改成任意值也不影响列表', () => {
  const base = world('R', [dispatch('d1', 'R', 'P1-R', 'submitted', 1)], [exec('d1', 'running', 2)])
  for (const work_state of ['idle', 'queued', 'active', 'waiting', 'blocked', 'failed'] as const) {
    const s = { ...base, tasks: base.tasks.map(x => ({ ...x, work_state })) }
    assert.deepEqual(taskList(s), taskList(base), work_state)
  }
})

// ------------------------------------------------ 排序、标题

test('列表按最近活动倒序平铺；标题取 title，缺省取目标首行', () => {
  const a = world('A', [dispatch('a1', 'A', 'P1-A', 'settled', 1)])
  const b = world('B', [dispatch('b1', 'B', 'P1-B', 'pending_start', 30)])
  const s: CoreSnapshot = {
    tasks: [task('T-A', { title: '有标题' }), task('T-B')], rooms: [...a.rooms, ...b.rooms],
    participants: [...a.participants, ...b.participants], messages: [message('m-a', 'A', 50)],
    dispatches: [...a.dispatches, ...b.dispatches], executions: [], operations: [],
  }
  const rows = taskList(s)
  assert.deepEqual(rows.map(r => r.taskId), ['T-A', 'T-B'], 'A 的消息（t50）晚于 B 的派工（t30）')
  assert.equal(rows[0]?.title, '有标题')
  assert.equal(rows[1]?.title, '目标 T-B')
  assert.equal(rows[0]?.lastActivityAt, t(50))
})

test('F009-CODE-005：置顶 / 收藏改的 updated_at 不算活动——收藏一个旧任务不会跳到「最近」首位', () => {
  const a = world('A', [dispatch('a1', 'A', 'P1-A', 'settled', 1)])
  const b = world('B', [dispatch('b1', 'B', 'P1-B', 'pending_start', 30)])
  const s: CoreSnapshot = {
    tasks: [task('T-A', { starred: true, updated_at: t(90) }), task('T-B')], rooms: [...a.rooms, ...b.rooms],
    participants: [...a.participants, ...b.participants], messages: [],
    dispatches: [...a.dispatches, ...b.dispatches], executions: [], operations: [],
  }
  const rows = taskList(s)
  assert.deepEqual(rows.map(r => r.taskId), ['T-B', 'T-A'], 'A 的最近活动是 t3（派工收口），B 是 t30；A 在 t90 被收藏不改变次序')
  assert.equal(rows[1]?.lastActivityAt, t(3))
})

// ------------------------------------------------ TR-001 活动事实与时间线

test('活动事实：每类都由 canonical 记录推导，source_key 稳定', () => {
  const ops: Operation[] = [
    { operation_id: 'op-a', kind: 'approval', state: 'settled', dispatch_id: 'd1', created_at: t(4), settled_at: t(5) },
    { operation_id: 'op-p', kind: 'approval', state: 'pending', dispatch_id: 'd1', created_at: t(6) },
    { operation_id: 'op-s', kind: 'send', state: 'settled', room_id: 'R', created_at: t(1), settled_at: t(1) },
  ]
  const s = world('R', [dispatch('d1', 'R', 'P1-R', 'settled', 1, { source_message_id: 'm1' })],
    [exec('d1', 'completed', 3, { ended_at: t(3) })], { messages: [message('m1', 'R', 1)], operations: ops })
  const keys = activityFacts(s).map(f => f.sourceKey).sort()
  assert.deepEqual(keys, [
    'dispatch:d1:pending_start', 'dispatch:d1:settled', 'dispatch:d1:submitted',
    'exec:E-d1:completed', 'msg:m1', 'op:op-a',
  ].sort(), 'pending 的 operation 与 send 类 operation 不产生活动事实；执行中间态不产生')
  assert.deepEqual(activityFacts(s), activityFacts(s), '同一记录两次推导完全一致')
})

test('Room 时间线：按时间排序，同一时刻消息先于它触发的派工', () => {
  const s = world('R', [dispatch('d1', 'R', 'P1-R', 'pending_start', 1, { source_message_id: 'm1' })], [], { messages: [message('m1', 'R', 1)] })
  assert.deepEqual(roomTimeline(s, 'R').map(f => f.sourceKey), ['msg:m1', 'dispatch:d1:pending_start'])
})

test('Room 时间线：unknown 的执行产生事实；running 不产生', () => {
  const s = world('R', [dispatch('d1', 'R', 'P1-R', 'submitted', 1), dispatch('d2', 'R', 'P2-R', 'submitted', 2)],
    [exec('d1', 'unknown', 9), exec('d2', 'running', 9)])
  const keys = roomTimeline(s, 'R').map(f => f.sourceKey)
  assert.ok(keys.includes('exec:E-d1:unknown'))
  assert.ok(!keys.some(k => k.startsWith('exec:E-d2')))
})

// ------------------------------------------------ 悬挂引用（design §7，四种各一条）

test('悬挂：Dispatch 的来源消息缺失 → 派工行仍在，标 source_message', () => {
  const s = world('R', [dispatch('d1', 'R', 'P1-R', 'pending_start', 1, { source_message_id: 'gone' })])
  const fact = roomTimeline(s, 'R').find(f => f.sourceKey === 'dispatch:d1:pending_start')
  assert.deepEqual(fact?.missing, ['source_message'])
})

test('悬挂：submitted 的 Dispatch 缺 ExecutionRef → 标 execution_ref', () => {
  const s = world('R', [dispatch('d1', 'R', 'P1-R', 'submitted', 1)])
  const fact = roomTimeline(s, 'R').find(f => f.sourceKey === 'dispatch:d1:submitted')
  assert.deepEqual(fact?.missing, ['execution_ref'])
})

test('悬挂：所属 Room 缺失的消息 / Dispatch 不进任何 Room 时间线，也不被删除', () => {
  const s = world('R', [dispatch('dx', 'NOPE', 'P1-R', 'pending_start', 1)], [], { messages: [message('mx', 'NOPE', 1)] })
  const frozen = structuredClone(s)
  assert.deepEqual(roomTimeline(s, 'R'), [])
  assert.deepEqual(roomTimeline(s, 'NOPE'), [])
  assert.deepEqual(s, frozen, '投影不修改输入')
})

test('悬挂：参与者缺失 → 标 participant（显示「未知成员」），不抛异常', () => {
  const s = world('R', [dispatch('d1', 'R', 'GHOST', 'pending_start', 1)], [], { messages: [message('m1', 'R', 0, 'GHOST-AUTHOR')] })
  const facts = roomTimeline(s, 'R')
  assert.deepEqual(facts.find(f => f.sourceKey === 'msg:m1')?.missing, ['participant'])
  assert.deepEqual(facts.find(f => f.sourceKey === 'dispatch:d1:pending_start')?.missing, ['participant'])
})

test('同一 Dispatch 有多个 ExecutionRef 时按最新 sequence 派生（补测：变异存活项）', () => {
  const s = world('R', [dispatch('d1', 'R', 'P1-R', 'submitted', 1)],
    [exec('d1', 'running', 2, { execution_id: 'E1', sequence: 1 }), exec('d1', 'waiting_approval', 3, { execution_id: 'E2', sequence: 2 })])
  assert.equal(statusOf(s).status, 'waiting_approval')
  const reversed = { ...s, executions: [...s.executions].reverse() }
  assert.equal(statusOf(reversed).status, 'waiting_approval', '与记录顺序无关')
})

test('列表行带主 Room id（最早创建的 Room），供点击进入；没有 Room 的任务不带', () => {
  const s = world('R', [])
  const withSecond: CoreSnapshot = { ...s, rooms: [...s.rooms, { room_id: 'R2', task_id: 'T-R', title: 'r2', state: 'active', created_at: t(9) }] }
  assert.equal(statusOf(withSecond).roomId, 'R')
  const noRoom: CoreSnapshot = { ...s, rooms: [] }
  assert.equal(statusOf(noRoom).roomId, undefined)
})

// ---------------------------------------------------------------- F005 T024：推荐派工在投影里的特例（DOC-079）

const rec = (over: Record<string, unknown>) => ({
  dispatch_id: 'rec', room_id: 'R', task_id: 'T', origin: 'member_recommended', target_participant_id: 'not-yet', combo_snapshot: { combo_ref: 'c' },
  instruction: 'i', context_sources: [], adoption: 'pending', state: 'proposed', idempotency_key: 'rec', created_at: '2026-09-25T08:10:00.000Z',
  recommendation: { source: 'member', suggestion_id: 'hs', action: 'next_member', rule: 'member_handoff', reason: '换组合验证', candidates: ['c'] }, ...over,
})
const recWorld = (d: Record<string, unknown>) => ({
  tasks: [], rooms: [{ room_id: 'R', task_id: 'T', title: 'R', state: 'active', created_at: '2026-09-25T08:00:00.000Z' }],
  participants: [], messages: [], dispatches: [d], executions: [], operations: [],
}) as never

test('F005：proposed 推荐只呈现为「推荐」（带来源 / 规则 / 理由 / 候选），不做成员缺失判定、没有启动事实', () => {
  const facts = activityFacts(recWorld(rec({})))
  assert.deepEqual(facts.map(f => [f.sourceKey, f.missing]), [['dispatch:rec:proposed', []]])
  assert.deepEqual([facts[0]!.recommendation?.origin, facts[0]!.recommendation?.detail.reason, facts[0]!.recommendation?.detail.candidates], ['member_recommended', '换组合验证', ['c']])
})

test('F005：拒绝 / 过期的推荐 = 推荐 + 取消两条事实；确认过的推荐启动事实取 confirmed_at', () => {
  const rejected = activityFacts(recWorld(rec({ state: 'cancelled', recommendation_outcome: 'rejected', settled_at: '2026-09-25T08:20:00.000Z' })))
  assert.deepEqual(rejected.map(f => f.sourceKey), ['dispatch:rec:proposed', 'dispatch:rec:cancelled'])
  assert.equal(rejected[0]!.recommendation?.outcome, 'rejected')
  const confirmed = activityFacts(recWorld(rec({ state: 'pending_start', recommendation_outcome: 'accepted_as_is', confirmed_at: '2026-09-25T08:30:00.000Z' })))
  assert.deepEqual(confirmed.map(f => [f.sourceKey, f.at]), [['dispatch:rec:proposed', '2026-09-25T08:10:00.000Z'], ['dispatch:rec:pending_start', '2026-09-25T08:30:00.000Z']])
  assert.deepEqual(confirmed[1]!.missing, ['participant'], '确认之后成员应已建：缺失照常标注')
})

// ------------------------------------------------ F009 T009 / IR-003：任务列表行的计数与置顶 / 收藏

test('F009 IR-003：attentionCount = 该任务提醒的不同 sourceKey 个数；needsAttention = attentionCount > 0', () => {
  const s = world('R1', [dispatch('D1', 'R1', 'P1-R1', 'failed', 1), dispatch('D2', 'R1', 'P2-R1', 'submitted', 2)], [exec('D2', 'waiting_approval', 3)])
  const row = statusOf(s)
  assert.equal(row.attentionCount, 2, '执行失败 + 等待审批，两个事项')
  assert.equal(row.needsAttention, true)
  const quiet = statusOf(world('R2', [dispatch('D3', 'R2', 'P1-R2', 'settled', 1)], [exec('D3', 'completed', 2)]))
  assert.deepEqual([quiet.attentionCount, quiet.needsAttention], [0, false])
})

test('F009 IR-003：行带 pinned / starred / key / lifecycle，原样取自 Task；key 为空时缺省', () => {
  const s = world('R1', [])
  const flagged = { ...s, tasks: [task('T-R1', { pinned: true, starred: true, key: 'ATL-12', lifecycle: 'closed' })] }
  const row = statusOf(flagged)
  assert.deepEqual([row.pinned, row.starred, row.key, row.lifecycle], [true, true, 'ATL-12', 'closed'])
  const plain = statusOf(s)
  assert.deepEqual([plain.pinned, plain.starred, 'key' in plain, plain.lifecycle], [false, false, false, 'open'])
})

// ------------------------------------------------ F033 FR-018：失败可人工确认（D-024，BUG-20260929006）

test('FR-018：确认过的失败不再命中执行失败，按已结束计——其余成员已结算 → 已完成、不需要介入', () => {
  const failed = dispatch('d1', 'R', 'P1-R', 'failed', 1, { failure_code: 'missing_source' })
  const done = dispatch('d2', 'R', 'P2-R', 'settled', 2)
  assert.deepEqual([statusOf(world('R', [failed, done])).status, statusOf(world('R', [failed, done])).needsAttention], ['failed', true], '未确认：照旧执行失败')
  const acked = { ...failed, failure_acknowledged_at: t(3) }
  const r = statusOf(world('R', [acked, done]))
  assert.deepEqual([r.status, r.needsAttention, r.attentionDispatchId], ['completed', false, undefined])
})

test('FR-018：只有确认过的失败 → 已完成；另一成员仍在跑 → 执行中；另一条未确认的失败照旧命中', () => {
  const acked = dispatch('d1', 'R', 'P1-R', 'failed', 1, { failure_code: 'start_interrupted', failure_acknowledged_at: t(3) })
  assert.equal(statusOf(world('R', [acked])).status, 'completed')
  assert.equal(statusOf(world('R', [acked, dispatch('d2', 'R', 'P2-R', 'submitted', 2)], [exec('d2', 'running', 2)])).status, 'running')
  const open = dispatch('d2', 'R', 'P2-R', 'failed', 2, { failure_code: 'interrupted' })
  const r = statusOf(world('R', [acked, open]))
  assert.deepEqual([r.status, r.attentionDispatchId], ['failed', 'd2'])
})
