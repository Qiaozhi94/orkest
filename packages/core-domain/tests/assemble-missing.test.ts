/**
 * F004 T006：装配缺项的识别与分类（spec FR-002 / FR-003、AC-003 / AC-005；design §5 第 3 步）。
 *
 * 口径（Round 4 DOC-027）：必需来源没有候选 → `missing_source`；有候选但不可读 → `unreadable_source`；
 * 可选来源不可读 → 不装配、不失败，记 `delivery = omitted`（DOC-035）。「任务目标」可由指令承担，永不算缺项。
 * 被验证对象按「显式 subject_dispatch_id → parent_dispatch_id → 最近一次」取，显式值不在候选里就是缺项，不回退。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { assembleContext } from '../src/index.ts'
import type { AssemblyDispatch, AssemblyInput, AssemblySnapshot, WorkMode } from '../src/index.ts'

const T = (s: number) => new Date(Date.UTC(2026, 8, 24, 10, 0, s)).toISOString()
const A = 'par_a'

function dsp(id: string, mode: WorkMode, settledAt: number, patch: Partial<AssemblyDispatch> = {}): AssemblyDispatch {
  return { dispatch_id: id, room_id: 'rom_1', task_id: 'tsk_1', mode, target_participant_id: A, state: 'settled', settled_at: T(settledAt), stopped: false, ...patch }
}

function input(mode: WorkMode, dispatches: readonly AssemblyDispatch[], patch: Partial<AssemblyInput> = {}, snapshot: Partial<AssemblySnapshot> = {}): AssemblyInput {
  return {
    mode, modeSource: 'user',
    snapshot: { room_id: 'rom_1', task: { task_id: 'tsk_1' }, messages: [{ message_id: 'msg_1', seq: 1 }, { message_id: 'msg_9', seq: 9 }], dispatches, ...snapshot },
    dispatch: { dispatch_id: 'dsp_now', target_participant_id: A, source_message_id: 'msg_9' },
    session: { kind: 'new' },
    ...patch,
  }
}

const resultOf = (i: AssemblyInput) => assembleContext(i).refs.filter(r => r.role === 'result').map(r => r.id)

test('验证：没有任何实现类派工、也没有显式对象 → result 缺项，missing_source（F033：讨论的回答可被显式选为对象，但不当缺省）', () => {
  const out = assembleContext(input('verify', [dsp('dsp_disc', 'discuss', 1)]))
  assert.deepEqual(out.missing, [{ role: 'result', reason: 'no_candidate', required: true }])
  assert.equal(out.failure, 'missing_source')
  assert.deepEqual(out.candidates, ['dsp_disc'], 'F033 检视对象放开：任一已结算派工都是候选')
})

test('验证：主动停止的实现、未结算的实现都不是候选', () => {
  const out = assembleContext(input('verify', [
    dsp('dsp_stopped', 'implement', 1, { stopped: true }),
    dsp('dsp_running', 'implement', 2, { state: 'submitted', settled_at: undefined }),
    dsp('dsp_failed', 'implement', 3, { state: 'failed' }),
  ]))
  assert.equal(out.failure, 'missing_source')
  assert.deepEqual(out.candidates, [])
})

test('验证：候选 = 同一范围内正常结算的实现 / 返工，最近结算的在前；缺省取最近一次', () => {
  const ds = [dsp('dsp_i1', 'implement', 1), dsp('dsp_r1', 'rework', 5), dsp('dsp_i2', 'implement', 3), dsp('dsp_other', 'implement', 9, { task_id: 'tsk_2', room_id: 'rom_2' })]
  const out = assembleContext(input('verify', ds))
  assert.deepEqual(out.candidates, ['dsp_r1', 'dsp_i2', 'dsp_i1'], '别的 Task 不在范围内')
  assert.deepEqual(resultOf(input('verify', ds)), ['dsp_r1'])
})

test('验证：显式 subject_dispatch_id 优先（即使更早）；不在候选里就是缺项，不回退到最近一次', () => {
  const ds = [dsp('dsp_i1', 'implement', 1), dsp('dsp_i2', 'implement', 3), dsp('dsp_stopped', 'implement', 5, { stopped: true })]
  const explicit = (subject: string) => input('verify', ds, { dispatch: { dispatch_id: 'dsp_now', target_participant_id: A, source_message_id: 'msg_9', subject_dispatch_id: subject } })
  assert.deepEqual(resultOf(explicit('dsp_i1')), ['dsp_i1'])
  for (const bad of ['dsp_stopped', 'dsp_nope']) {
    const out = assembleContext(explicit(bad))
    assert.deepEqual(out.missing, [{ role: 'result', reason: 'no_candidate', required: true, id: bad }], bad)
    assert.equal(out.failure, 'missing_source', bad)
  }
})

test('验证：没有显式值时取 parent_dispatch_id（它是候选时），否则最近一次（F005 推荐派工）', () => {
  const ds = [dsp('dsp_i1', 'implement', 1), dsp('dsp_i2', 'implement', 3), dsp('dsp_fail', 'implement', 4, { state: 'failed' })]
  const withParent = (parent: string) => input('verify', ds, { dispatch: { dispatch_id: 'dsp_now', target_participant_id: A, parent_dispatch_id: parent } })
  assert.deepEqual(resultOf(withParent('dsp_i1')), ['dsp_i1'])
  assert.deepEqual(resultOf(withParent('dsp_fail')), ['dsp_i2'], 'parent 不是候选（未正常结算）→ 最近一次')
})

test('返工：result = 该成员上一次正常结算的实现 / 返工；verdict = 以它为对象的最近一次验证；验证别的结果不算', () => {
  const ds = [
    dsp('dsp_impl', 'implement', 1),
    dsp('dsp_other_member', 'implement', 2, { target_participant_id: 'par_b' }),
    dsp('dsp_v_other', 'verify', 3, { target_participant_id: 'par_v1', subject_dispatch_id: 'dsp_other_member' }),
    dsp('dsp_v_old', 'verify', 4, { target_participant_id: 'par_v2', subject_dispatch_id: 'dsp_impl' }),
    dsp('dsp_v_new', 'verify', 6, { target_participant_id: 'par_v3', subject_dispatch_id: 'dsp_impl' }),
    dsp('dsp_v_stopped', 'verify', 7, { target_participant_id: 'par_v4', subject_dispatch_id: 'dsp_impl', stopped: true }),
  ]
  const refs = assembleContext(input('rework', ds)).refs
  assert.deepEqual(refs.filter(r => r.role === 'result').map(r => r.id), ['dsp_impl'])
  assert.deepEqual(refs.filter(r => r.role === 'verdict').map(r => r.id), ['dsp_v_new'])
})

test('返工：没有针对该结果的验证 → verdict 缺项；成员没有正常结算的实现 → result 与 verdict 都缺', () => {
  const noVerdict = assembleContext(input('rework', [dsp('dsp_impl', 'implement', 1), dsp('dsp_v', 'verify', 2, { target_participant_id: 'par_v', subject_dispatch_id: 'dsp_else' })]))
  assert.deepEqual(noVerdict.missing, [{ role: 'verdict', reason: 'no_candidate', required: true }])
  assert.equal(noVerdict.failure, 'missing_source')
  const nothing = assembleContext(input('rework', [dsp('dsp_impl', 'implement', 1, { stopped: true })]))
  assert.deepEqual(nothing.missing.map(m => m.role), ['result', 'verdict'])
})

test('不可读：必需来源 → unreadable_source；可选来源 → omitted、不失败；in_session 的回答不读、不算不可读', () => {
  const ds = [dsp('dsp_plan', 'plan', 1, { target_participant_id: 'par_p' }), dsp('dsp_impl', 'implement', 2)]
  const verify = assembleContext(input('verify', ds, {}, { unreadableAnswers: ['dsp_impl'] }))
  assert.deepEqual(verify.missing, [{ role: 'result', reason: 'unreadable', required: true, id: 'dsp_impl' }])
  assert.equal(verify.failure, 'unreadable_source')

  const implement = assembleContext(input('implement', ds, {}, { unreadableAnswers: ['dsp_plan', 'dsp_impl'] }))
  assert.equal(implement.failure, undefined)
  assert.deepEqual(implement.refs.filter(r => r.kind === 'answer').map(r => [r.id, r.role, r.delivery]), [['dsp_plan', 'plan', 'omitted'], ['dsp_impl', 'result', 'omitted']])
  assert.deepEqual(implement.missing, [
    { role: 'plan', reason: 'unreadable', required: false, id: 'dsp_plan' },
    { role: 'result', reason: 'unreadable', required: false, id: 'dsp_impl' },
  ])

  const resumed = assembleContext(input('implement', ds, { session: { kind: 'resume', renderedInSession: [], ownAnswers: ['dsp_impl'] } }, { unreadableAnswers: ['dsp_impl'] }))
  assert.equal(resumed.refs.find(r => r.id === 'dsp_impl')?.delivery, 'in_session')
  assert.deepEqual(resumed.missing.filter(m => m.id === 'dsp_impl'), [])
})

test('讨论：历史里的回答必需可读；收窄去掉不可读的那条后成功', () => {
  const ds = [dsp('dsp_impl', 'implement', 1), dsp('dsp_plan', 'plan', 2, { target_participant_id: 'par_p' })]
  const failed = assembleContext(input('discuss', ds, {}, { unreadableAnswers: ['dsp_impl'] }))
  assert.equal(failed.failure, 'unreadable_source')
  const narrowed = assembleContext(input('discuss', ds, { override: { removed: [{ kind: 'answer', id: 'dsp_impl' }], expanded: false } }, { unreadableAnswers: ['dsp_impl'] }))
  assert.equal(narrowed.failure, undefined)
  assert.equal(narrowed.refs.some(r => r.id === 'dsp_impl'), false)
  assert.deepEqual(narrowed.policy, { mode: 'discuss', mode_source: 'user', overridden: true, override: { removed: [{ kind: 'answer', id: 'dsp_impl' }], expanded: false }, direction: 'narrowed' })
})

test('收窄去掉必需项 → 该角色缺项（reason = removed）；去掉「任务目标」不算缺项', () => {
  const ds = [dsp('dsp_impl', 'implement', 1)]
  const removedResult = assembleContext(input('verify', ds, { override: { removed: [{ kind: 'answer', id: 'dsp_impl' }], expanded: false } }))
  assert.deepEqual(removedResult.missing, [{ role: 'result', reason: 'removed', required: true, id: 'dsp_impl' }])
  assert.equal(removedResult.failure, 'missing_source')
  const removedGoal = assembleContext(input('verify', ds, { override: { removed: [{ kind: 'task', id: 'tsk_1' }], expanded: false } }))
  assert.equal(removedGoal.failure, undefined)
  assert.equal(removedGoal.refs.some(r => r.role === 'goal'), false)
})

test('指令不可被收窄去掉', () => {
  const out = assembleContext(input('plan', [], { override: { removed: [{ kind: 'instruction', id: 'msg_9' }], expanded: false } }))
  assert.deepEqual(out.refs.filter(r => r.role === 'instruction').map(r => r.id), ['msg_9'])
})

test('扩大：在本模式的来源之外补上「整个 Room」的历史（消息 + 回答），方向 expanded；两种覆盖同时 → both', () => {
  // F033：规划并入实现类，缺省对象取最近一次实现类派工——规划放在实现之前结算，缺省对象仍是 dsp_impl。
  const ds = [dsp('dsp_impl', 'implement', 1), dsp('dsp_plan', 'plan', 0, { target_participant_id: 'par_p' })]
  const expanded = assembleContext(input('verify', ds, { override: { removed: [], expanded: true } }))
  assert.deepEqual(expanded.refs.map(r => [r.role, r.id]), [
    ['goal', 'tsk_1'], ['history', 'msg_1'], ['history', 'dsp_plan'], ['result', 'dsp_impl'], ['instruction', 'msg_9'],
  ], '被验证的回答已在 result，不在 history 重复')
  assert.equal(expanded.policy.direction, 'expanded')
  const both = assembleContext(input('verify', ds, { override: { removed: [{ kind: 'task', id: 'tsk_1' }], expanded: true } }))
  assert.deepEqual([both.policy.overridden, both.policy.direction], [true, 'both'])
})

test('失败码优先级：同时有「没有候选」与「不可读」时报 missing_source', () => {
  const ds = [dsp('dsp_impl', 'implement', 1)]
  const out = assembleContext(input('rework', ds, {}, { unreadableAnswers: ['dsp_impl'] }))
  assert.deepEqual(out.missing.map(m => [m.role, m.reason]), [['result', 'unreadable'], ['verdict', 'no_candidate']])
  assert.equal(out.failure, 'missing_source')
})

test('F004-CODE-001：扩大覆盖时具体角色不被 history 吞掉——返工的验证意见 / 上次结果、实现的上次结果与计划各归其位', () => {
  const ds = [
    dsp('dsp_plan', 'plan', 1, { target_participant_id: 'par_p' }),
    dsp('dsp_impl', 'implement', 2),
    dsp('dsp_ver', 'verify', 3, { target_participant_id: 'par_v', subject_dispatch_id: 'dsp_impl' }),
  ]
  const rework = assembleContext(input('rework', ds, { override: { removed: [], expanded: true } }))
  const roleOf = (out: ReturnType<typeof assembleContext>, id: string) => out.refs.filter(r => r.id === id).map(r => r.role)
  assert.deepEqual(roleOf(rework, 'dsp_ver'), ['verdict'])
  assert.deepEqual(roleOf(rework, 'dsp_impl'), ['result'])
  assert.deepEqual(roleOf(rework, 'dsp_plan'), ['history'], '不属于任何具体角色的回答仍归历史')
  const implement = assembleContext(input('implement', ds, { override: { removed: [], expanded: true } }))
  assert.deepEqual(roleOf(implement, 'dsp_plan'), ['plan'])
  assert.deepEqual(roleOf(implement, 'dsp_impl'), ['result'])
})

test('F004-CODE-001：返工 + 扩大 + 收窄掉验证意见 → 验证意见缺项（reason = removed）、missing_source，不静默少给', () => {
  const ds = [dsp('dsp_impl', 'implement', 2), dsp('dsp_ver', 'verify', 3, { target_participant_id: 'par_v', subject_dispatch_id: 'dsp_impl' })]
  const out = assembleContext(input('rework', ds, { override: { removed: [{ kind: 'answer', id: 'dsp_ver' }], expanded: true } }))
  assert.deepEqual(out.missing, [{ role: 'verdict', reason: 'removed', required: true, id: 'dsp_ver' }])
  assert.equal(out.failure, 'missing_source')
})
