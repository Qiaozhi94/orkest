/**
 * F004 T005：六种工作模式的来源矩阵与 `assembleContext`（spec FR-001 / FR-002、AC-001 / AC-010；design §4）。
 *
 * 装配器是纯函数：输入是模式 + 不可变快照 + 会话状态，输出 typed ref（每项标 rendered / in_session）与策略。
 * 快照里只有 id、顺序与状态，没有任何正文（NFR-003）；正文由渲染层按 rendered 项另读。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { assembleContext } from '../src/index.ts'
import type { AssemblyDispatch, AssemblyInput, AssemblySnapshot, ContextRef, WorkMode } from '../src/index.ts'

const T = (s: number) => new Date(Date.UTC(2026, 8, 24, 10, 0, s)).toISOString()
const A = 'par_a'
const B = 'par_b#2'

/** Room 内三条消息（m3 是本次的触发消息）；同一 Task 里有规划、实现、针对实现的验证，以及一条被主动停止的实现。 */
const DISPATCHES: readonly AssemblyDispatch[] = [
  { dispatch_id: 'dsp_plan', room_id: 'rom_1', task_id: 'tsk_1', mode: 'plan', target_participant_id: A, state: 'settled', settled_at: T(10), stopped: false },
  { dispatch_id: 'dsp_impl', room_id: 'rom_1', task_id: 'tsk_1', mode: 'implement', target_participant_id: A, state: 'settled', settled_at: T(20), stopped: false },
  { dispatch_id: 'dsp_verify', room_id: 'rom_1', task_id: 'tsk_1', mode: 'verify', target_participant_id: B, state: 'settled', settled_at: T(30), stopped: false, subject_dispatch_id: 'dsp_impl' },
  { dispatch_id: 'dsp_stopped', room_id: 'rom_1', task_id: 'tsk_1', mode: 'implement', target_participant_id: 'par_c', state: 'settled', settled_at: T(40), stopped: true },
]

const SNAPSHOT: AssemblySnapshot = {
  room_id: 'rom_1',
  task: { task_id: 'tsk_1' },
  messages: [{ message_id: 'msg_1', seq: 1 }, { message_id: 'msg_2', seq: 2 }, { message_id: 'msg_3', seq: 3 }],
  dispatches: DISPATCHES,
}

function input(mode: WorkMode, patch: Partial<AssemblyInput> = {}): AssemblyInput {
  return {
    mode, modeSource: 'user', snapshot: SNAPSHOT,
    dispatch: { dispatch_id: 'dsp_now', target_participant_id: A, source_message_id: 'msg_3' },
    session: { kind: 'new' },
    ...patch,
  }
}

/** role → [kind, id][]，便于逐格对照来源矩阵。 */
function byRole(refs: readonly ContextRef[]): Record<string, [string, string][]> {
  const out: Record<string, [string, string][]> = {}
  for (const r of refs) (out[r.role] ??= []).push([r.kind, r.id])
  return out
}

const GOAL: [string, string][] = [['task', 'tsk_1']]
const HISTORY_MSGS: [string, string][] = [['message', 'msg_1'], ['message', 'msg_2']]
const INSTRUCTION: [string, string][] = [['instruction', 'msg_3']]

test('来源矩阵：六种模式在新会话下各自装配出的来源', () => {
  // F016：`execute` 的装配（命令清单为必需来源）由 F016 T015 的 execute-delivery 测试覆盖，这张矩阵只管 F004 的六种。
  const expected: Record<Exclude<WorkMode, 'execute'>, Record<string, [string, string][]>> = {
    discuss: {
      goal: GOAL,
      history: [...HISTORY_MSGS, ['answer', 'dsp_plan'], ['answer', 'dsp_impl'], ['answer', 'dsp_verify']],
      instruction: INSTRUCTION,
    },
    plan: { goal: GOAL, history: HISTORY_MSGS, instruction: INSTRUCTION },
    implement: { goal: GOAL, plan: [['answer', 'dsp_plan']], history: HISTORY_MSGS, result: [['answer', 'dsp_impl']], instruction: INSTRUCTION },
    verify: { goal: GOAL, result: [['answer', 'dsp_impl']], instruction: INSTRUCTION },
    rework: { goal: GOAL, result: [['answer', 'dsp_impl']], verdict: [['answer', 'dsp_verify']], instruction: INSTRUCTION },
    research: { goal: GOAL, instruction: INSTRUCTION },
  }
  for (const mode of Object.keys(expected) as Exclude<WorkMode, 'execute'>[]) {
    const out = assembleContext(input(mode))
    assert.deepEqual(byRole(out.refs), expected[mode], mode)
    assert.deepEqual(out.missing, [], `${mode} 不缺项`)
    for (const r of out.refs) assert.equal(r.delivery, 'rendered', `${mode}：新会话全部 rendered`)
  }
})

test('装配结果按角色排序：goal → plan → history → result → verdict → instruction', () => {
  const roles = assembleContext(input('implement')).refs.map(r => r.role)
  assert.deepEqual([...new Set(roles)], ['goal', 'plan', 'history', 'result', 'instruction'])
})

test('验证模式不带任何历史：实现过程的消息与其它回答都不进装配', () => {
  const ids = assembleContext(input('verify')).refs.map(r => r.id)
  for (const id of ['msg_1', 'msg_2', 'dsp_plan', 'dsp_verify', 'dsp_stopped']) assert.equal(ids.includes(id), false, id)
})

test('续派：会话里已下发过的来源与该会话自己的回答记 in_session，其余 rendered', () => {
  const out = assembleContext(input('implement', { session: { kind: 'resume', renderedInSession: ['tsk_1', 'msg_1'], ownAnswers: ['dsp_impl'] } }))
  const delivery = Object.fromEntries(out.refs.map(r => [r.id, r.delivery]))
  assert.deepEqual(delivery, {
    tsk_1: 'in_session', dsp_plan: 'rendered', msg_1: 'in_session', msg_2: 'rendered', dsp_impl: 'in_session', msg_3: 'rendered',
  })
})

test('in_session 按 id 认：上次作为指令下发的触发消息，这次作为历史出现时仍是 in_session', () => {
  const out = assembleContext(input('plan', { session: { kind: 'resume', renderedInSession: ['msg_2'], ownAnswers: [] } }))
  assert.equal(out.refs.find(r => r.id === 'msg_2')?.delivery, 'in_session')
})

test('指令总是本次渲染；没有触发消息的派工（F005 推荐派工）取派工 id', () => {
  const resumed = assembleContext(input('plan', { session: { kind: 'resume', renderedInSession: ['msg_3'], ownAnswers: [] } }))
  assert.deepEqual(resumed.refs.filter(r => r.role === 'instruction').map(r => [r.id, r.delivery]), [['msg_3', 'rendered']])
  const noMessage = assembleContext(input('plan', { dispatch: { dispatch_id: 'dsp_now', target_participant_id: A } }))
  assert.deepEqual(noMessage.refs.filter(r => r.role === 'instruction').map(r => [r.kind, r.id]), [['instruction', 'dsp_now']])
  assert.deepEqual(noMessage.refs.filter(r => r.role === 'history').map(r => r.id), ['msg_1', 'msg_2', 'msg_3'], '无触发消息：Room 全部消息都是「此前」')
})

test('没有 Task 的 Room：目标不装配、不算缺项', () => {
  const { task: _task, ...noTask } = SNAPSHOT
  for (const mode of ['verify', 'research', 'implement'] as const) {
    const out = assembleContext(input(mode, { snapshot: { ...noTask, dispatches: DISPATCHES.map(({ task_id: _t, ...d }) => d) } }))
    assert.equal(out.refs.some(r => r.role === 'goal'), false, mode)
    assert.deepEqual(out.missing, [], mode)
  }
})

test('策略快照：mode / mode_source 原样记录，未覆盖时 overridden = false 且不带 override / direction', () => {
  assert.deepEqual(assembleContext(input('research', { modeSource: 'default' })).policy, { mode: 'research', mode_source: 'default', overridden: false })
})

test('确定性（NFR-002）：同一输入两次结果相同；快照里消息与派工的顺序打乱不影响结果', () => {
  const a = assembleContext(input('discuss'))
  assert.deepEqual(assembleContext(input('discuss')), a)
  const shuffled = { ...SNAPSHOT, messages: [...SNAPSHOT.messages].reverse(), dispatches: [...DISPATCHES].reverse() }
  assert.deepEqual(assembleContext(input('discuss', { snapshot: shuffled })), a)
})

test('输入不被修改（纯函数）', () => {
  const frozen = input('rework')
  const before = JSON.stringify(frozen)
  assembleContext(frozen)
  assert.equal(JSON.stringify(frozen), before)
})
