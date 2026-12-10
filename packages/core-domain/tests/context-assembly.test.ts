/**
 * F033 T039（`FR-014`, `AC-014`；design §2「检视对象放开」「回到实现」；静默失效清单 #6）。
 *
 * - 检视对象 = 任一已结算派工的回答（不再限于实现 / 返工），或指定文件路径（`file` 类来源，role = result）；
 *   没有显式对象时仍缺省取最近一次实现类派工，没有就缺项——不会悄悄拿一段讨论当对象；
 * - 回到实现（沿开发的 fail 边）：对象是派工 → 必需来源 = 检视意见 + 被检视派工的回答；对象是文件 → 检视意见 + 被检视文件、
 *   不要求也不装配上次结果；缺任一即显式失败；
 * - 文件读不出 → unreadable_source；文件来源每次都渲染（内容可能已改），不按 in_session 去重。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { assembleContext } from '../src/index.ts'
import type { AssemblyDispatch, AssemblyInput, AssemblySnapshot, WorkMode } from '../src/index.ts'

const T = (s: number) => new Date(Date.UTC(2026, 9, 4, 10, 0, s)).toISOString()
const A = 'par_a'

function dsp(id: string, mode: WorkMode, settledAt: number, patch: Partial<AssemblyDispatch> = {}): AssemblyDispatch {
  return { dispatch_id: id, room_id: 'rom_1', task_id: 'tsk_1', mode, target_participant_id: A, state: 'settled', settled_at: T(settledAt), stopped: false, ...patch }
}

function input(mode: WorkMode, dispatches: readonly AssemblyDispatch[], dispatch: Partial<AssemblyInput['dispatch']> = {}, snapshot: Partial<AssemblySnapshot> = {}): AssemblyInput {
  return {
    mode, modeSource: 'user',
    snapshot: { room_id: 'rom_1', task: { task_id: 'tsk_1' }, messages: [{ message_id: 'msg_1', seq: 1 }, { message_id: 'msg_9', seq: 9 }], dispatches, ...snapshot },
    dispatch: { dispatch_id: 'dsp_now', target_participant_id: 'par_v', source_message_id: 'msg_9', ...dispatch },
    session: { kind: 'new' },
  }
}
const of = (i: AssemblyInput, role: string) => assembleContext(i).refs.filter(r => r.role === role).map(r => [r.kind, r.id])

test('检视对象放开：显式选一条讨论 / 规划 / 检视的回答都可以，候选列出同范围全部已结算派工', () => {
  const ds = [dsp('dsp_disc', 'discuss', 1), dsp('dsp_plan', 'plan', 2), dsp('dsp_ver', 'verify', 3, { target_participant_id: 'par_v0', subject_dispatch_id: 'dsp_plan' })]
  for (const id of ['dsp_disc', 'dsp_plan', 'dsp_ver']) {
    const out = assembleContext(input('verify', ds, { subject_dispatch_id: id }))
    assert.deepEqual(out.refs.filter(r => r.role === 'result').map(r => r.id), [id], id)
    assert.equal(out.failure, undefined, id)
  }
  assert.deepEqual(assembleContext(input('verify', ds)).candidates, ['dsp_ver', 'dsp_plan', 'dsp_disc'])
})

test('没有显式对象：缺省取最近一次实现类派工（实现 / 规划 / 返工）；只有讨论时缺项，不拿讨论当对象', () => {
  const ds = [dsp('dsp_impl', 'implement', 1), dsp('dsp_disc', 'discuss', 5)]
  assert.deepEqual(of(input('verify', ds), 'result'), [['answer', 'dsp_impl']])
  const onlyTalk = assembleContext(input('verify', [dsp('dsp_disc', 'discuss', 5)]))
  assert.deepEqual([onlyTalk.failure, onlyTalk.missing], ['missing_source', [{ role: 'result', reason: 'no_candidate', required: true }]])
})

test('检视文件：subject_paths 进 result（file 类），不缺项；不再自动挑一条回答；带摘要', () => {
  const ds = [dsp('dsp_impl', 'implement', 1)]
  const out = assembleContext(input('verify', ds, { subject_paths: ['docs/spec.md', 'docs/design.md'] }, { fileDigests: { 'docs/spec.md': 'aa', 'docs/design.md': 'bb' } }))
  assert.deepEqual(out.refs.filter(r => r.role === 'result').map(r => [r.kind, r.id, r.sha256]), [['file', 'docs/spec.md', 'aa'], ['file', 'docs/design.md', 'bb']])
  assert.equal(out.failure, undefined)
  const both = assembleContext(input('verify', ds, { subject_paths: ['docs/spec.md'], subject_dispatch_id: 'dsp_impl' }))
  assert.deepEqual(both.refs.filter(r => r.role === 'result').map(r => r.id), ['dsp_impl', 'docs/spec.md'], '显式派工与文件可同时给')
})

test('文件读不出 → unreadable_source；收窄去掉全部文件 → 缺项（removed）', () => {
  const unreadable = assembleContext(input('verify', [], { subject_paths: ['docs/gone.md'] }, { unreadableFiles: ['docs/gone.md'] }))
  assert.deepEqual([unreadable.failure, unreadable.missing], ['unreadable_source', [{ role: 'result', reason: 'unreadable', required: true, id: 'docs/gone.md' }]])
  const removed = assembleContext({ ...input('verify', [], { subject_paths: ['docs/spec.md'] }), override: { removed: [{ kind: 'file', id: 'docs/spec.md' }], expanded: false } })
  assert.equal(removed.failure, 'missing_source')
})

test('文件来源每次都渲染：续派同一会话里已出现过的路径不记 in_session（内容可能已改）', () => {
  const out = assembleContext({ ...input('verify', [], { subject_paths: ['docs/spec.md'] }), session: { kind: 'resume', renderedInSession: ['docs/spec.md'], ownAnswers: [] } })
  assert.equal(out.refs.find(r => r.kind === 'file')?.delivery, 'rendered')
})

test('回到实现（对象是派工）：必需来源 = 检视意见 + 被检视派工的回答；不另找该成员的「上次结果」', () => {
  const ds = [dsp('dsp_a', 'implement', 1), dsp('dsp_other', 'implement', 2), dsp('dsp_v', 'verify', 3, { target_participant_id: 'par_v', subject_dispatch_id: 'dsp_a' })]
  const i = input('implement', ds, { target_participant_id: A, fail_edge: { verdict_dispatch_id: 'dsp_v', result_dispatch_id: 'dsp_a' } })
  const out = assembleContext(i)
  assert.deepEqual([of(i, 'verdict'), of(i, 'result')], [[['answer', 'dsp_v']], [['answer', 'dsp_a']]])
  assert.equal(out.failure, undefined)
  const lost = assembleContext(input('implement', ds.filter(d => d.dispatch_id !== 'dsp_v'), { target_participant_id: A, fail_edge: { verdict_dispatch_id: 'dsp_v', result_dispatch_id: 'dsp_a' } }))
  assert.deepEqual([lost.failure, lost.missing.map(m => m.role)], ['missing_source', ['verdict']], '检视意见不在 → 显式失败（静默失效清单 #6）')
})

test('回到实现（对象是文件）：检视意见 + 被检视文件；不装配该成员的上次结果，也不要求', () => {
  const ds = [dsp('dsp_prev', 'implement', 1, { target_participant_id: 'par_b' }), dsp('dsp_v', 'verify', 3, { target_participant_id: 'par_v' })]
  const i = input('implement', ds, { target_participant_id: 'par_b', fail_edge: { verdict_dispatch_id: 'dsp_v', subject_paths: ['docs/spec.md'] } })
  const out = assembleContext(i)
  assert.deepEqual(out.refs.filter(r => r.role === 'verdict' || r.role === 'result').map(r => [r.role, r.kind, r.id]), [['result', 'file', 'docs/spec.md'], ['verdict', 'answer', 'dsp_v']])
  assert.equal(out.failure, undefined)
  const noFile = assembleContext(input('implement', ds, { target_participant_id: 'par_b', fail_edge: { verdict_dispatch_id: 'dsp_v', subject_paths: ['docs/spec.md'] } }, { unreadableFiles: ['docs/spec.md'] }))
  assert.equal(noFile.failure, 'unreadable_source')
})

test('F033 T019 / FR-006：首条消息即目标——触发消息是快照给出的 goal_echo_message_id 时，指令 ref 标 goal_echo，目标只作 goal 给一份', () => {
  const echo = { task: { task_id: 'tsk_1', goal_echo_message_id: 'msg_start' } }
  const out = assembleContext(input('implement', [], { source_message_id: 'msg_start' }, { messages: [{ message_id: 'msg_start', seq: 1 }], ...echo }))
  const instruction = out.refs.find(r => r.role === 'instruction')
  assert.equal(instruction?.goal_echo, true)
  assert.deepEqual(out.refs.filter(r => r.role === 'goal').map(r => r.id), ['tsk_1'], '目标照常作为 goal 渲染一次')
  assert.equal(out.failure, undefined)
  // 反例：别的消息触发、或快照没给出 goal_echo_message_id（正文与目标不等）时不标。
  const other = assembleContext(input('implement', [], { source_message_id: 'msg_2' }, { messages: [{ message_id: 'msg_start', seq: 1 }, { message_id: 'msg_2', seq: 2 }], ...echo }))
  assert.equal(other.refs.find(r => r.role === 'instruction')?.goal_echo, undefined)
  const plain = assembleContext(input('implement', [], { source_message_id: 'msg_start' }, { messages: [{ message_id: 'msg_start', seq: 1 }], task: { task_id: 'tsk_1' } }))
  assert.equal(plain.refs.find(r => r.role === 'instruction')?.goal_echo, undefined)
})

test('BUG-20260929002 原路径：任务里只有讨论 + 规划，成员推荐检视规划（父派工 = 规划、无显式对象）→ 规划的回答作检视对象，不再 missing_source', () => {
  const ds = [dsp('dsp_disc', 'discuss', 1), dsp('dsp_plan', 'plan', 2)]
  const out = assembleContext(input('verify', ds, { parent_dispatch_id: 'dsp_plan' }))
  assert.equal(out.failure, undefined)
  assert.deepEqual(out.refs.filter(r => r.role === 'result').map(r => r.id), ['dsp_plan'])
  // 没有父派工也没有显式对象：缺省对象同样包括规划。
  assert.deepEqual(assembleContext(input('verify', ds)).refs.filter(r => r.role === 'result').map(r => r.id), ['dsp_plan'])
  // F033-CODE-047：之后又有一条更新的实现——缺省对象会是它，父派工（规划）仍须优先，断言才单独有判别力。
  const withImpl = [...ds, dsp('dsp_impl', 'implement', 3)]
  assert.deepEqual(assembleContext(input('verify', withImpl, { parent_dispatch_id: 'dsp_plan' })).refs.filter(r => r.role === 'result').map(r => r.id), ['dsp_plan'])
})
