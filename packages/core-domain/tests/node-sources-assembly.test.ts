/**
 * F016 T015：装配读节点追加的必需来源——「验证实现」的 `plan`、执行的 `command_plan`；缺项即 `missing_source`（#6）；
 * 执行只给目标、命令清单与指令（不带历史与回答）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { assembleContext } from '../src/index.ts'
import type { AssemblyInput } from '../src/index.ts'

const settled = (id: string, mode: 'implement' | 'verify', at: string) => ({ dispatch_id: id, room_id: 'rom', task_id: 'tsk', mode, target_participant_id: `p_${id}`, state: 'settled' as const, settled_at: at, stopped: false })

function input(mode: 'implement' | 'execute', dispatch: Partial<AssemblyInput['dispatch']>): AssemblyInput {
  return {
    mode, modeSource: 'user', session: { kind: 'new' },
    snapshot: { room_id: 'rom', task: { task_id: 'tsk' }, messages: [{ message_id: 'msg_1', seq: 1 }], dispatches: [settled('dsp_design', 'implement', 'a'), settled('dsp_review', 'verify', 'b')] },
    dispatch: { dispatch_id: 'dsp_new', target_participant_id: 'p_new', ...dispatch },
  }
}

test('验证实现：要求计划——有候选给出（必需、须可读），没有即 missing_source', () => {
  const ok = assembleContext(input('implement', { node_required: ['plan'], node_sources: { plan: 'dsp_design' } }))
  assert.equal(ok.failure, undefined)
  assert.deepEqual(ok.refs.filter(r => r.role === 'plan').map(r => r.id), ['dsp_design'])
  assert.equal(assembleContext(input('implement', { node_required: ['plan'] })).failure, 'missing_source')
  assert.equal(assembleContext(input('implement', { node_required: ['plan'], node_sources: { plan: 'dsp_gone' } })).failure, 'missing_source')
})

test('执行：只给目标、命令清单与指令；没有清单即 missing_source', () => {
  const ok = assembleContext(input('execute', { source_message_id: 'msg_1', node_sources: { command_plan: 'hsg_1' } }))
  assert.equal(ok.failure, undefined)
  assert.deepEqual(ok.refs.map(r => [r.kind, r.role]), [['task', 'goal'], ['command_plan', 'command_plan'], ['instruction', 'instruction']])
  assert.equal(assembleContext(input('execute', { source_message_id: 'msg_1' })).failure, 'missing_source')
})

test('T044：finding_brief 渲染为独立引用、不是必需来源，也不顶替回到实现的检视意见（缺即 missing_source）', () => {
  const withBrief = assembleContext(input('implement', { finding_brief: true }))
  assert.deepEqual(withBrief.refs.filter(r => r.role === 'finding_brief').map(r => [r.kind, r.id]), [['finding_brief', 'dsp_new']])
  assert.equal(withBrief.failure, undefined)
  const failEdge = assembleContext(input('implement', { finding_brief: true, fail_edge: { verdict_dispatch_id: 'dsp_gone' } }))
  assert.equal(failEdge.failure, 'missing_source')
})
