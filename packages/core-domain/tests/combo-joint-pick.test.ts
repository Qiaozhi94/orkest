/**
 * F016-CODE-053（`IR-008` / `UX-008`；design §5 推进机制 4）——一条消息 @ 多位成员、只有一个「归入」：对**全部**目标求共同合法归属。
 * - 任一目标须选（含验证实例候选，或非验证候选多于一个）→ 整条消息须选；
 * - 可选的只有对每个目标都是候选的实例（外加「新开」：每个目标各开一个以自己派工为起点的实例，对所有目标同时合法）；
 * - 没有共同实例 → 「这些成员的归属不同，请分开发送」；
 * - 结果与 @ 的顺序无关。Core send（`jointChoiceRejection`）与输入框（`instancePickOf`）共用这一口径。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { BEHAVIOR_COMBO, COMBO_PICK_DIVERGENT_TEXT, directCandidatesOf, jointChoiceRejection, jointDirectPickOf, pickComboDirect } from '../src/index.ts'
import type { ComboInstance } from '../src/index.ts'

/** 开发实例：检视不通过、回到原作者 `author` 的实现（`same_author_or_suggested`）；`author` 缺省 = 不限作者（起点）。 */
const dev = (id: string, author?: string): ComboInstance => ({
  id, comboId: 'develop', defVersion: BEHAVIOR_COMBO.develop.version, dispatchIds: [], ended: false, lastActivityAt: '2026-10-09T08:00:00.000Z',
  next: { nodeId: 'implement', behavior: 'implement', ...(author === undefined ? {} : { author }) },
})
const P1 = 'p_author'
const P3 = 'p_other'

const joint = (instances: readonly ComboInstance[], targets: readonly string[], behavior: 'implement' | 'verify' | 'execute' = 'implement') =>
  jointDirectPickOf(behavior, targets.map(t => directCandidatesOf(instances, behavior, t)))
const summary = (j: ReturnType<typeof joint>) => ({ required: j.required, common: j.common.map(i => i.id), canStartNew: j.canStartNew, divergent: j.divergent })
/** Core 逐目标的结论（send 的循环）：全部目标都 assign 才算接受。 */
const coreAccepts = (instances: readonly ComboInstance[], targets: readonly string[], comboInstanceId?: string) =>
  targets.every(t => pickComboDirect(instances, { dispatchId: `dsp_${t}`, behavior: 'implement', targetParticipantId: t, ...(comboInstanceId === undefined ? {} : { comboInstanceId }) }).kind === 'assign')

test('P3（非作者）+ P1（两个实例等返工）：须选、没有共同实例 → 分开发送；两种 @ 顺序结果相同', () => {
  const instances = [dev('bci:a', P1), dev('bci:b', P1)]
  const forward = summary(joint(instances, [P3, P1]))
  const backward = summary(joint(instances, [P1, P3]))
  assert.deepEqual(forward, { required: true, common: [], canStartNew: true, divergent: true })
  assert.deepEqual(backward, forward, '结果与 @ 顺序无关')
  for (const order of [[P3, P1], [P1, P3]]) {
    const j = joint(instances, order)
    assert.equal(jointChoiceRejection(j), COMBO_PICK_DIVERGENT_TEXT, '未选 → 分开发送')
    assert.equal(coreAccepts(instances, order), false)
    for (const id of ['bci:a', 'bci:b']) {
      assert.equal(jointChoiceRejection(j, id), COMBO_PICK_DIVERGENT_TEXT, `${id} 只对 P1 合法`)
      assert.equal(coreAccepts(instances, order, id), false, 'Core 逐目标校验同样拒绝')
    }
    assert.equal(jointChoiceRejection(j, 'new'), undefined, '「新开」对每个目标都合法')
    assert.equal(coreAccepts(instances, order, 'new'), true)
  }
})

test('一个目标不须选（只有一个候选）、另一个须选：共同实例可选且 Core 接受；非共同实例被拒；顺序无关', () => {
  // bci:c 不限作者（两人都是候选）；bci:a / bci:b 回到 P1。P3 只有 bci:c（不须选），P1 有三个（须选）。
  const instances = [dev('bci:a', P1), dev('bci:c'), dev('bci:b', P1)]
  const forward = summary(joint(instances, [P3, P1]))
  assert.deepEqual(forward, { required: true, common: ['bci:c'], canStartNew: true, divergent: false })
  assert.deepEqual(summary(joint(instances, [P1, P3])), forward)
  for (const order of [[P3, P1], [P1, P3]]) {
    const j = joint(instances, order)
    assert.match(jointChoiceRejection(j) ?? '', /不止一个进行中的组合实例/, '未选 → 须选')
    assert.equal(coreAccepts(instances, order), false)
    assert.equal(jointChoiceRejection(j, 'bci:c'), undefined)
    assert.equal(coreAccepts(instances, order, 'bci:c'), true, '共同实例：UI 列出、Core 接受')
    assert.equal(jointChoiceRejection(j, 'bci:a'), COMBO_PICK_DIVERGENT_TEXT)
    assert.equal(coreAccepts(instances, order, 'bci:a'), false, '只对 P1 合法：UI 不列、Core 拒绝')
    assert.match(jointChoiceRejection(j, 'bci:gone') ?? '', /已结束或下一步不是这个行为/)
  }
})

test('一个目标不须选（没有候选，会自动新开）、另一个须选：没有共同实例 → 分开发送（Core 对任一实例都拒）', () => {
  const instances = [dev('bci:a', P1), dev('bci:b', P1)]
  const j = joint(instances, [P1, P3])
  assert.equal(j.divergent, true)
  assert.equal(coreAccepts(instances, [P1, P3], 'bci:a'), false)
})

test('都不须选 → 不须选（各自自动归属）；单目标与 pickComboDirect 一致', () => {
  // P1 只有 bci:a、P3 只有 bci:c：各自只有一个非验证候选，Core 各自自动归入，整条消息不须选。
  const instances = [dev('bci:a', P1), dev('bci:c', P3)]
  assert.equal(joint(instances, [P1, P3]).required, false)
  assert.equal(jointChoiceRejection(joint(instances, [P1, P3])), undefined)
  assert.equal(coreAccepts(instances, [P1, P3]), true)
  const two = [dev('bci:a'), dev('bci:b')]
  assert.deepEqual(summary(joint(two, [P1])), { required: true, common: ['bci:a', 'bci:b'], canStartNew: true, divergent: false })
})

test('执行不能新开：没有共同实例时连「新开」也没有', () => {
  const v = (id: string): ComboInstance => ({ id, comboId: 'verify', defVersion: BEHAVIOR_COMBO.verify.version, dispatchIds: [], ended: false, lastActivityAt: '', next: { nodeId: 'execute', behavior: 'execute' } })
  const j = joint([v('bci:v')], [P1, P3], 'execute')
  assert.deepEqual(summary(j), { required: true, common: ['bci:v'], canStartNew: false, divergent: false })
  assert.match(jointChoiceRejection(j, 'new') ?? '', /不能新开/)
})
