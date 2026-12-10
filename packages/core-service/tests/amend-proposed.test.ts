/**
 * F016 T039（`IR-003`, `FR-007`, `AC-007`；design §4「补附推荐」、§5「开发」fail 边附 Finding，DOC-005 / DOC-020）。
 *
 * 插件处理完检视的 Finding 后，对仍是 `proposed` 的推荐（典型是「开发」fail 边回原作者的那张）并入 Finding：只改 `finding_brief`
 * （ids 取并集、文本按 id 合并），**不改指令正文**——草稿的只读条从投影实时读它，不依赖草稿刷新。按 ids 集合幂等；
 * 推荐已确认 / 拒绝 / 过期 → `not_proposed`，不改任何记录。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { CLAUDE, DEFAULT_FACTS, dispatchHarness } from './support/dispatch-harness.ts'

async function proposed() {
  const h = await dispatchHarness({ f005: { facts: () => DEFAULT_FACTS } })
  const parent = await h.dispatched('m-1', '@claude 检视', [CLAUDE.comboRef])
  const d = await h.dispatch.propose({
    roomId: h.room.room_id, origin: 'member_recommended', sourceId: 'hs-x', parentDispatchId: parent.dispatchId, comboRef: CLAUDE.comboRef, mode: 'implement',
    instruction: '按检视意见返工', recommendation: { source: 'member', action: 'next_member', rule: 'member_handoff', reason: 'r' },
  })
  assert.ok(!('ok' in d))
  return { h, d }
}

test('并入 finding_brief：ids 并集、文本按 id 合并，指令不变；同一批再补附不改', async () => {
  const { h, d } = await proposed()
  const r1 = await h.dispatch.capability.amendProposed({ taskId: h.task.task_id, dispatchId: d.dispatch_id, findingBrief: { ids: ['fnd_1'], text: 'fnd_1 [major] a.ts:3 并发' } })
  assert.ok(!('ok' in r1), JSON.stringify(r1))
  const r2 = await h.dispatch.capability.amendProposed({ taskId: h.task.task_id, dispatchId: d.dispatch_id, findingBrief: { ids: ['fnd_1', 'fnd_2'], text: 'fnd_1 [major] a.ts:3 并发\nfnd_2 [minor] a.ts 命名' } })
  assert.ok(!('ok' in r2))
  const after = h.f.store.get('dispatches', d.dispatch_id)!
  assert.deepEqual(after.finding_brief?.ids, ['fnd_1', 'fnd_2'])
  assert.equal(after.finding_brief?.text, 'fnd_1 [major] a.ts:3 并发\nfnd_2 [minor] a.ts 命名')
  assert.equal(after.instruction, '按检视意见返工', '不改指令正文')
  await h.dispatch.capability.amendProposed({ taskId: h.task.task_id, dispatchId: d.dispatch_id, findingBrief: { ids: ['fnd_2'], text: 'fnd_2 [minor] a.ts 命名' } })
  assert.deepEqual(h.f.store.get('dispatches', d.dispatch_id)!.finding_brief, after.finding_brief, '幂等')
})

test('推荐不再是 proposed（已确认）→ not_proposed，不改记录；派工不存在 → dispatch_not_found', async () => {
  const { h, d } = await proposed()
  await h.f.store.put('dispatches', { ...d, state: 'pending_start' })
  const r = await h.dispatch.capability.amendProposed({ taskId: h.task.task_id, dispatchId: d.dispatch_id, findingBrief: { ids: ['fnd_9'], text: 'fnd_9 x' } })
  assert.ok('ok' in r && r.ok === false && r.code === 'not_proposed')
  assert.equal(h.f.store.get('dispatches', d.dispatch_id)!.finding_brief, undefined)
  const missing = await h.dispatch.capability.amendProposed({ taskId: h.task.task_id, dispatchId: 'dsp_nope', findingBrief: { ids: ['a'], text: 'a' } })
  assert.ok('ok' in missing && missing.ok === false && missing.code === 'dispatch_not_found')
})
