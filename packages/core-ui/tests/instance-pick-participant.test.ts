/**
 * F016-CODE-047 — 「归入」候选回到原作者的节点时按**参与者**比较（与 Core `pickComboDirect` 的 `acceptsDirect` 同口径）：
 * 同组合有两个编号成员时，@ 了另一个成员不是候选（否则 UI 给出的实例会被 Core 以 combo_instance_mismatch 拒）；
 * 按组合 @（Core 映射为该组合的默认成员）只在原作者就是默认成员时是候选。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { RoomView } from '@qiaozhi/orkest-core-service/types'

import { instancePickOf } from '../src/client/instance-pick.ts'

const X = 'codex/cli-login/gpt/high'
const inst = (over: Record<string, unknown>) => ({ id: 'bci:a', comboId: 'develop', comboLabel: '开发', defVersion: 'builtin:develop@1', dispatchIds: [], ended: false, lastActivityAt: '', nextNodeId: 'implement', nextBehavior: 'implement', ...over })
// 两个候选：bci:a 回到原作者 par_n1（X 的编号成员），bci:b 无作者约束——前者是否候选决定须不须选。
const view = (author: Record<string, unknown>): Pick<RoomView, 'comboInstances'> => ({ comboInstances: [inst(author), inst({ id: 'bci:b' })] as never })
const numbered = { nextAuthorComboRef: X, nextAuthorParticipantId: 'par_n1' }
const byDefault = { nextAuthorComboRef: X, nextAuthorParticipantId: 'par_def', nextAuthorDefault: true }

test('原作者是编号成员：@ 同组合的另一个成员 → 不是候选；@ 原作者本人 → 是候选', () => {
  assert.deepEqual(instancePickOf(view(numbered), 'implement', { comboRef: X, mention: { participantId: 'par_n2' } }), { required: false })
  assert.equal(instancePickOf(view(numbered), 'implement', { comboRef: X, mention: { participantId: 'par_n1' } }).required, true)
  assert.deepEqual(instancePickOf(view(numbered), 'implement', { comboRef: X, mention: { comboRef: X } }), { required: false }, '按组合 @ 落到默认成员，不是原作者')
})

test('原作者是该组合的默认成员：按组合 @ → 是候选；@ 别的成员 → 不是', () => {
  assert.equal(instancePickOf(view(byDefault), 'implement', { comboRef: X, mention: { comboRef: X } }).required, true)
  assert.deepEqual(instancePickOf(view(byDefault), 'implement', { comboRef: X, mention: { participantId: 'par_n1' } }), { required: false })
})
