/**
 * F016-CODE-053（`UX-008` / `IR-008`）——一条消息 @ 多位成员只有一个「归入」：输入框按**全部** @ 目标求候选（与 Core send 同一个
 * core-domain 判定 `jointDirectPickOf`），不再只看第一个目标：
 * - 任一目标须选 → 显示「归入」；只列对每个目标都合法的实例（外加「新开」）；
 * - 没有共同实例 → 提示「这些成员的归属不同，请分开发送」，未选不能发送（能新开时只剩「新开」可选）；
 * - 结果与 @ 顺序无关，且与 Core 逐目标的判定（`pickComboDirect`）一致：列出的都被接受，没列出的都被拒。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { BEHAVIOR_COMBO, pickComboDirect } from '@qiaozhi/orkest-core-domain'
import type { ComboInstance } from '@qiaozhi/orkest-core-domain'
import type { RoomView } from '@qiaozhi/orkest-core-service/types'

import { instancePickHintOf, instancePickOf } from '../src/client/instance-pick.ts'
import type { InstancePick } from '../src/client/instance-pick.ts'
import { sendBlockOf } from '../src/client/views/composer-model.ts'

const X = 'codex/cli-login/gpt/high'
const Y = 'claude-code/cli-login/sonnet/high'
const P1 = { comboRef: X, mention: { participantId: 'par_p1' } }
const P3 = { comboRef: Y, mention: { participantId: 'par_p3' } }
const DIVERGENT = /这些成员的归属不同，请分开发送/

/** 同一份夹具的两种形态：Core 的 `ComboInstance` 与投影给输入框的 `ComboInstanceView`。`author` 缺省 = 不限作者。 */
function fixture(spec: readonly { readonly id: string; readonly author?: string }[]) {
  const core: ComboInstance[] = spec.map(s => ({
    id: s.id, comboId: 'develop', defVersion: BEHAVIOR_COMBO.develop.version, dispatchIds: [], ended: false, lastActivityAt: '',
    next: { nodeId: 'implement', behavior: 'implement', ...(s.author === undefined ? {} : { author: s.author }) },
  }))
  const view: Pick<RoomView, 'comboInstances'> = {
    comboInstances: spec.map(s => ({
      id: s.id, comboId: 'develop', comboLabel: '开发', defVersion: BEHAVIOR_COMBO.develop.version, dispatchIds: [], ended: false, lastActivityAt: '',
      nextNodeId: 'implement', nextNodeLabel: '实现', nextBehavior: 'implement' as const,
      ...(s.author === undefined ? {} : { nextAuthorComboRef: X, nextAuthorParticipantId: s.author }),
    })),
  }
  return { core, view }
}

const ids = (p: InstancePick) => (p.required ? p.options.map(o => o.id) : [])
/** Core 逐目标结论：全部目标都 assign 才算接受。 */
const coreAccepts = (core: readonly ComboInstance[], targets: readonly (typeof P1)[], comboInstanceId?: string) =>
  targets.every(t => pickComboDirect(core, { dispatchId: `dsp_${t.mention.participantId}`, behavior: 'implement', targetParticipantId: t.mention.participantId, ...(comboInstanceId === undefined ? {} : { comboInstanceId }) }).kind === 'assign')

test('P3（非作者）在前、P1（两个实例等返工）在后：仍显示「归入」——只剩「新开」并提示分开发送；与 @ 顺序无关', () => {
  const { view, core } = fixture([{ id: 'bci:a', author: 'par_p1' }, { id: 'bci:b', author: 'par_p1' }])
  const forward = instancePickOf(view, 'implement', [P3, P1])
  assert.deepEqual(forward, { required: true, divergent: true, options: [{ id: 'new', label: '新开' }] })
  assert.deepEqual(instancePickOf(view, 'implement', [P1, P3]), forward, '结果与 @ 顺序无关')
  assert.match(instancePickHintOf(forward, undefined) ?? '', DIVERGENT)
  // 与 Core 一致：未选拒、两个实例都拒、「新开」接受。
  assert.equal(coreAccepts(core, [P3, P1]), false)
  for (const id of ['bci:a', 'bci:b']) assert.equal(coreAccepts(core, [P3, P1], id), false, id)
  assert.equal(coreAccepts(core, [P3, P1], 'new'), true)
  // 单独 @ P1：照旧列两个实例，没有分开发送的提示。
  const solo = instancePickOf(view, 'implement', [P1])
  assert.deepEqual(ids(solo), ['bci:a', 'bci:b', 'new'])
  assert.equal(solo.required && solo.divergent, undefined)
})

test('一个目标不须选、另一个须选：只列两人共同的实例（+ 新开），列出的 Core 都接受、没列出的 Core 都拒', () => {
  const { view, core } = fixture([{ id: 'bci:a', author: 'par_p1' }, { id: 'bci:c' }, { id: 'bci:b', author: 'par_p1' }])
  for (const order of [[P3, P1], [P1, P3]]) {
    const pick = instancePickOf(view, 'implement', order)
    assert.deepEqual(ids(pick), ['bci:c', 'new'], '只列交集')
    assert.equal(pick.required && pick.divergent, undefined)
    assert.equal(coreAccepts(core, order), false, '未选：Core 也拒（P1 须选）')
    for (const id of ids(pick)) assert.equal(coreAccepts(core, order, id), true, `列出的 ${id}：Core 接受`)
    for (const id of ['bci:a', 'bci:b']) assert.equal(coreAccepts(core, order, id), false, `没列出的 ${id}：Core 拒绝`)
  }
})

test('都不须选：不显示「归入」（Core 各自自动归属）', () => {
  const { view, core } = fixture([{ id: 'bci:a', author: 'par_p1' }, { id: 'bci:c', author: 'par_p3' }])
  assert.deepEqual(instancePickOf(view, 'implement', [P3, P1]), { required: false })
  assert.equal(coreAccepts(core, [P3, P1]), true)
})

test('交集为空：发送闸拦下并给出分开发送的提示；选了「新开」放行', () => {
  const { view } = fixture([{ id: 'bci:a', author: 'par_p1' }, { id: 'bci:b', author: 'par_p1' }])
  const pick = instancePickOf(view, 'implement', [P3, P1])
  assert.ok(pick.required && pick.divergent)
  const gate = { draftMissing: [], instanceRequired: true, instanceDivergent: true, pickedInstance: undefined, verifyReady: true } as const
  const block = sendBlockOf(gate)
  assert.equal(block?.code, 'combo_instance_divergent')
  assert.match(block?.text ?? '', DIVERGENT)
  assert.equal(sendBlockOf({ ...gate, pickedInstance: 'new' }), undefined)
})

test('执行不能新开：交集为空时一个选项都没有，仍提示分开发送', () => {
  const v = (id: string, author?: string) => ({
    id, comboId: 'verify', comboLabel: '验证', defVersion: BEHAVIOR_COMBO.verify.version, dispatchIds: [], ended: false, lastActivityAt: '',
    nextNodeId: 'execute', nextNodeLabel: '执行', nextBehavior: 'execute' as const, ...(author === undefined ? {} : { nextAuthorComboRef: X, nextAuthorParticipantId: author }),
  })
  const pick = instancePickOf({ comboInstances: [v('bci:v1', 'par_p1'), v('bci:v2', 'par_p3')] }, 'execute', [P1, P3])
  assert.deepEqual(pick, { required: true, divergent: true, options: [] })
  assert.match(instancePickHintOf(pick, undefined) ?? '', DIVERGENT)
})
