/**
 * F016-CODE-053（`IR-008`；design §5 推进机制 4）：一条消息 @ 多位成员只有一个「归入」——Core 按**全部**目标求共同合法归属
 * （core-domain `jointDirectPickOf` / `jointChoiceRejection`，输入框 `instancePickOf` 同口径）。
 *
 * 夹具：Codex 的两个实现各在一个开发实例里被检视不通过（两个实例都回到 Codex 返工，`same_author_or_suggested`），Claude 不是原作者。
 * 结果与 @ 顺序无关；没有共同实例 → 「分开发送」；「新开」对每个目标都合法（各开一个以自己派工为起点的实例）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { CLAUDE, CODEX, DEFAULT_FACTS, ZCODE, dispatchHarness } from './support/dispatch-harness.ts'
import { answered, delivered, reload, reviewed } from './support/mode-harness.ts'

async function twoReworkInstances() {
  const h = await dispatchHarness({ f005: { facts: () => DEFAULT_FACTS } })
  const a = await answered(h, 'm-a', 'implement', 'A。')
  const b = await answered(h, 'm-b', 'implement', 'B。')
  await reviewed(h, 'm-va', a.dispatch_id, 'fail')
  await reviewed(h, 'm-vb', b.dispatch_id, 'fail')
  const ia = reload(h, a.dispatch_id).behavior_combo_instance_id
  const ib = reload(h, b.dispatch_id).behavior_combo_instance_id
  assert.ok(ia !== undefined && ib !== undefined && ia !== ib, '前提：两个开发实例')
  const sendTo = (clientMessageId: string, refs: readonly string[], comboInstanceId?: string) => h.dispatch.send({
    roomId: h.room.room_id, clientMessageId, body: '接着做', mentions: refs.map(comboRef => ({ comboRef })), mode: 'implement',
    ...(comboInstanceId === undefined ? {} : { comboInstanceId }),
  })
  return { h, ia, ib, sendTo }
}

/** 被 `combo_instance_mismatch` 拒绝时返回原因，否则返回一段必不匹配的说明。 */
function rejected(r: unknown): string {
  const x = r as { ok?: boolean; code?: string; message?: string }
  return x.ok === false && x.code === 'combo_instance_mismatch' ? x.message ?? '' : `未按 combo_instance_mismatch 拒绝：${JSON.stringify(r)}`
}

const ORDERS = [[CLAUDE.comboRef, CODEX.comboRef], [CODEX.comboRef, CLAUDE.comboRef]] as const

test('P3（非作者）+ P1（两个实例等返工）：两种 @ 顺序都拒（分开发送）、选任一实例都拒、不写记录；选「新开」两人各开一个实例', async () => {
  const { h, ia, ib, sendTo } = await twoReworkInstances()
  try {
    const before = h.f.store.list('dispatches').length
    let n = 0
    for (const order of ORDERS) {
      assert.match(rejected(await sendTo(`m-x${n++}`, order)), /这些成员的归属不同，请分开发送/, `未选：${order.join(' + ')}`)
      for (const id of [ia, ib]) assert.match(rejected(await sendTo(`m-x${n++}`, order, id)), /这些成员的归属不同，请分开发送/, `选 ${id}`)
    }
    assert.equal(h.f.store.list('dispatches').length, before, '被拒的发送不写任何派工')
    // 单独 @ 原作者：照旧是「须选」，不是「分开发送」。
    assert.match(rejected(await sendTo('m-solo', [CODEX.comboRef])), /不止一个进行中的组合实例/)
    const fresh = await sendTo('m-new', [CLAUDE.comboRef, CODEX.comboRef], 'new')
    assert.ok(fresh.ok, JSON.stringify(fresh))
    const created = fresh.dispatches.map(d => reload(h, d.dispatch_id))
    assert.equal(created.length, 2)
    for (const d of created) assert.equal(d.behavior_combo_instance_id, `bci:${d.dispatch_id}`, '新开：每个目标一个以自己派工为起点的实例')
  } finally { await h.f.close() }
})

test('一个目标不须选（只有一个候选）、另一个须选：共同实例被接受（两种顺序都可），只对一人合法的实例被拒', async () => {
  const { h, ia, sendTo } = await twoReworkInstances()
  try {
    // Zcode 开一个实现在跑的实例 C：下一节点是起点「实现」，不限作者——Claude 只有 C 一个候选（不须选），Codex 有 A / B / C（须选）。
    const c = await delivered(h, 'm-c', 'implement', [ZCODE.comboRef])
    const ic = reload(h, c.dispatch_id).behavior_combo_instance_id
    assert.ok(ic !== undefined && ic !== ia)
    let n = 0
    for (const order of ORDERS) {
      assert.match(rejected(await sendTo(`m-y${n++}`, order)), /不止一个进行中的组合实例/, '未选 → 须选（有共同实例，不是「分开发送」）')
      assert.match(rejected(await sendTo(`m-y${n++}`, order, ia)), /这些成员的归属不同，请分开发送/, 'A 只对 Codex 合法')
    }
    const into = await sendTo('m-into', ORDERS[1], ic)
    assert.ok(into.ok, JSON.stringify(into))
    assert.deepEqual(into.dispatches.map(d => reload(h, d.dispatch_id).behavior_combo_instance_id), [ic, ic], '两个目标都归入共同实例')
  } finally { await h.f.close() }
})
