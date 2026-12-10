/**
 * F016 T042（`FR-010`, `IR-008`, `AC-012`；design §5 推进机制 4，DOC-004 / DOC-024）——直接派工的实例归属。
 *
 * 候选 = 下一节点行为与本次行为相同的进行中实例（回到原作者的节点还须目标是原作者）。
 * - 「验证」实例永不自动归入；候选里有验证实例、或非验证候选多于一个 → 须选（`needs_pick`，列候选与能否新开）；
 * - 显式选：`'new'` → 新开；某实例 → 须仍是候选，否则 `mismatch`；
 * - 只有一个非验证候选且没有验证候选 → 照旧自动归入；没有候选 → 新开。
 * 反例：开发实例已结束、验证实例等「验证实现」时直接派「实现」→ 要求选择，不会被冻结成测试轨。
 * 推荐确认的兜底（`assignComboDirect`）同样不自动归入验证实例。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { BEHAVIOR_COMBO, assignComboDirect, pickComboDirect } from '../src/index.ts'
import type { ComboInstance } from '../src/index.ts'

const dev = (id: string, over: Partial<ComboInstance> = {}): ComboInstance => ({
  id, comboId: 'develop', defVersion: BEHAVIOR_COMBO.develop.version, dispatchIds: [], currentNode: 'verify', ended: false, lastActivityAt: '2026-10-09T08:00:00.000Z',
  next: { nodeId: 'implement', behavior: 'implement', author: 'p_author' }, ...over,
})
const ver = (id: string, over: Partial<ComboInstance> = {}): ComboInstance => ({
  id, comboId: 'verify', defVersion: BEHAVIOR_COMBO.verify.version, dispatchIds: [], currentNode: 'design', ended: false, lastActivityAt: '2026-10-09T09:00:00.000Z',
  next: { nodeId: 'impl', behavior: 'implement', author: 'p_author' }, boundInstanceId: 'bci:dev', ...over,
})
const input = (over: { comboInstanceId?: string; targetParticipantId?: string; behavior?: 'implement' | 'verify' | 'execute' } = {}) =>
  ({ dispatchId: 'dsp_new', behavior: over.behavior ?? 'implement', targetParticipantId: over.targetParticipantId ?? 'p_author', ...(over.comboInstanceId === undefined ? {} : { comboInstanceId: over.comboInstanceId }) })

test('只有一个非验证候选、没有验证候选 → 自动归入；没有候选 → 新开', () => {
  assert.deepEqual(pickComboDirect([dev('bci:a')], input()), { kind: 'assign', assignment: { behavior_combo_instance_id: 'bci:a', behavior_node_id: 'implement', behavior_combo_def_version: BEHAVIOR_COMBO.develop.version } })
  assert.deepEqual(pickComboDirect([dev('bci:a', { ended: true })], input()), { kind: 'assign', assignment: { behavior_combo_instance_id: 'bci:dsp_new', behavior_node_id: 'implement', behavior_combo_def_version: BEHAVIOR_COMBO.develop.version } })
  assert.equal((pickComboDirect([dev('bci:a')], input({ targetParticipantId: 'p_other' })) as { assignment?: { behavior_combo_instance_id: string } }).assignment?.behavior_combo_instance_id, 'bci:dsp_new', '回到原作者的节点：别的成员不是候选')
})

test('有验证实例候选 → 须选（反例：开发已结束、验证等实现时不被冻结成测试轨）；选「新开」→ 开发实例', () => {
  const r = pickComboDirect([ver('bci:v'), dev('bci:a', { ended: true })], input())
  assert.equal(r.kind, 'needs_pick')
  assert.deepEqual(r.kind === 'needs_pick' ? [r.candidates.map(c => c.id), r.canStartNew] : [], [['bci:v'], true])
  const fresh = pickComboDirect([ver('bci:v')], input({ comboInstanceId: 'new' }))
  assert.deepEqual(fresh, { kind: 'assign', assignment: { behavior_combo_instance_id: 'bci:dsp_new', behavior_node_id: 'implement', behavior_combo_def_version: BEHAVIOR_COMBO.develop.version } })
  const into = pickComboDirect([ver('bci:v')], input({ comboInstanceId: 'bci:v' }))
  assert.deepEqual(into, { kind: 'assign', assignment: { behavior_combo_instance_id: 'bci:v', behavior_node_id: 'impl', behavior_combo_def_version: BEHAVIOR_COMBO.verify.version, track: 'test', behavior_bound_instance_id: 'bci:dev' } })
})

test('非验证候选多于一个 → 须选；选其一归入；选了非候选（已结束 / 行为不符 / 不存在）→ mismatch', () => {
  const two = [dev('bci:a'), dev('bci:b')]
  assert.equal(pickComboDirect(two, input()).kind, 'needs_pick')
  assert.equal((pickComboDirect(two, input({ comboInstanceId: 'bci:b' })) as { assignment: { behavior_combo_instance_id: string } }).assignment.behavior_combo_instance_id, 'bci:b')
  for (const id of ['bci:gone', 'bci:ended', 'bci:x']) {
    const r = pickComboDirect([...two, dev('bci:ended', { ended: true }), dev('bci:x', { next: { nodeId: 'verify', behavior: 'verify' } })], input({ comboInstanceId: id }))
    assert.equal(r.kind, 'mismatch', id)
  }
})

test('执行：只能归入在执行节点上的验证实例，不能新开', () => {
  const atExecute = ver('bci:v', { currentNode: 'review', next: { nodeId: 'execute', behavior: 'execute' } })
  const r = pickComboDirect([atExecute], input({ behavior: 'execute' }))
  assert.deepEqual(r.kind === 'needs_pick' ? [r.candidates.map(c => c.id), r.canStartNew] : r, [['bci:v'], false])
  assert.equal(pickComboDirect([atExecute], input({ behavior: 'execute', comboInstanceId: 'new' })).kind, 'mismatch')
})

test('推荐确认的兜底：不自动归入验证实例', () => {
  const a = assignComboDirect([ver('bci:v'), dev('bci:a')], { dispatchId: 'dsp_new', behavior: 'implement', targetParticipantId: 'p_author' })
  assert.equal(a?.behavior_combo_instance_id, 'bci:a')
  const only = assignComboDirect([ver('bci:v')], { dispatchId: 'dsp_new', behavior: 'implement', targetParticipantId: 'p_author' })
  assert.equal(only?.behavior_combo_instance_id, 'bci:dsp_new')
})
