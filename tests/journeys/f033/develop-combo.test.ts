/**
 * F033 T039 [TEST] · 旅程：内置行为组合「讨论」「开发」（spec `FR-014` 各 Scenario；`AC-014`；ADR-0013 决策 4 / 5）。
 *
 * 经 Core 公开服务 + 可控假执行器 + 真实 storage-domain 走完整条链：派工 → 成员 handoff → 落推荐 → 确认 → 交付；
 * 「这次给了它什么」以派工的 context_refs 与假执行器实际收到的 prompt 为准。不 mock Core 内部。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { BEHAVIOR_COMBO, defaultMemberIdOf } from '@qiaozhi/orkest-core-domain'

import {
  answerAndSettle, attentionOf, CLAUDE, CLAUDE_REF, CODEX, CODEX_REF, coordinatorOf, createJourneyHarness, executionOf, handoff, isRejected,
  onlyRecommendation, openTaskRoom, promptOf, reload, send, sendAndDeliver, sendDeliverAndAnswer,
} from '../f005/helpers.ts'
import type { JourneyHarness } from '../f005/helpers.ts'

const GOAL = '修订 F033 三件套'
const DEV = BEHAVIOR_COMBO.develop.version

const comboOf = (h: JourneyHarness, id: string) => {
  const d = reload(h, id)
  return [d.behavior_combo_instance_id, d.behavior_node_id, d.behavior_combo_def_version]
}
const refs = (h: JourneyHarness, id: string, role: string) => (reload(h, id).context_refs ?? []).filter(r => r.role === role).map(r => [r.kind, r.id])

async function confirmed(h: JourneyHarness, parent: string, key: string): Promise<string> {
  const rec = onlyRecommendation(h, parent)
  const out = await coordinatorOf(h).confirm(rec.dispatch_id, { idempotencyKey: key })
  assert.ok(!isRejected(out), JSON.stringify(out))
  await h.elapseStartWindow()
  return rec.dispatch_id
}

test('讨论完成不打扰：不派生提醒，任务不标需要介入', async () => {
  const h = await createJourneyHarness()
  try {
    const { task, room } = await openTaskRoom(h, GOAL)
    await sendDeliverAndAnswer(h, { roomId: room.room_id, clientMessageId: 'm-1', body: '@codex 聊聊下一步', mentions: [CODEX], mode: 'discuss' }, '可以先改 spec。')
    assert.deepEqual(attentionOf(h, room.room_id), [])
    const row = h.projection.taskList().find(r => r.taskId === task.task_id)
    assert.deepEqual([row?.needsAttention, row?.attentionCount], [false, 0])
  } finally { await h.close() }
})

test('讨论之后交给实现：原样发出 → 新开开发实例，派工记该实例与「实现」节点；原讨论实例结束', async () => {
  const h = await createJourneyHarness()
  try {
    const { room } = await openTaskRoom(h, GOAL)
    const talk = await sendAndDeliver(h, { roomId: room.room_id, clientMessageId: 'm-1', body: '@codex 聊聊下一步', mentions: [CODEX], mode: 'discuss' })
    assert.equal((await handoff(h, talk.dispatch_id, { action: 'next_member', combo_ref: CLAUDE_REF, mode: 'implement', instruction: '按讨论结论改 spec §3', reason: '可以动手' })).ok, true)
    await answerAndSettle(h, talk.dispatch_id, '结论：改 spec §3。')
    const impl = await confirmed(h, talk.dispatch_id, 'c-1')
    assert.deepEqual(comboOf(h, impl), [`bci:${impl}`, 'implement', DEV])
    const instances = h.raw.projection.comboInstances(room.room_id)
    assert.equal(instances.find(i => i.id === reload(h, talk.dispatch_id).behavior_combo_instance_id)?.ended, true)
    assert.equal(h.raw.projection.defaultBehavior(room.room_id), 'implement', '实现还在跑：下一节点仍未推进')
  } finally { await h.close() }
})

test('检视不通过回到原作者：目标改写为 D 的作者、续用其会话，装配检视意见与上次结果；D 记 reworked；建议记录留痕', async () => {
  const h = await createJourneyHarness()
  try {
    const { room } = await openTaskRoom(h, GOAL)
    const d = await sendAndDeliver(h, { roomId: room.room_id, clientMessageId: 'm-1', body: '@codex 实现安装段', mentions: [CODEX], mode: 'implement' })
    assert.equal((await handoff(h, d.dispatch_id, { action: 'next_member', combo_ref: CLAUDE_REF, mode: 'verify', instruction: '检视安装段', reason: '要独立检视' })).ok, true)
    await answerAndSettle(h, d.dispatch_id, '写好了三步。')
    const v = await confirmed(h, d.dispatch_id, 'c-1')
    assert.deepEqual(comboOf(h, v), [reload(h, d.dispatch_id).behavior_combo_instance_id, 'verify', DEV])
    // 成员建议交给别的组合（Claude），回到实现时仍改写为原作者（Codex 的默认成员）
    assert.equal((await handoff(h, v, { action: 'next_member', combo_ref: CLAUDE_REF, mode: 'implement', instruction: '第 2 步缺 Windows', reason: '不通过' })).ok, true)
    await answerAndSettle(h, v, '不通过：第 2 步缺 Windows。')
    const rec = onlyRecommendation(h, v)
    const author = reload(h, d.dispatch_id).target_participant_id
    assert.deepEqual([rec.target_participant_id, rec.combo_snapshot.combo_ref], [author, CODEX_REF])
    assert.equal(h.raw.store.list('handoff_suggestions').find(s => s.dispatch_id === v)?.target_rewritten_from, CLAUDE_REF)
    const r = await confirmed(h, v, 'c-2')
    assert.equal(executionOf(h, r).executor_session_id, executionOf(h, d.dispatch_id).executor_session_id, '续用原作者会话')
    assert.deepEqual([refs(h, r, 'verdict'), refs(h, r, 'result')], [[['answer', v]], [['answer', d.dispatch_id]]])
    assert.match(promptOf(h, r), /第 2 步缺 Windows/u)
    assert.deepEqual(comboOf(h, r), [reload(h, d.dispatch_id).behavior_combo_instance_id, 'implement', DEV])
    assert.equal(reload(h, d.dispatch_id).adoption, 'reworked', 'fail 边实现视同返工')
  } finally { await h.close() }
})

test('检视文件不通过后修订：目标取建议组合，装配检视意见与被检视文件、不含上次结果，不报 missing_source', async () => {
  const h = await createJourneyHarness()
  try {
    const { room } = await openTaskRoom(h, GOAL)
    h.raw.executors.workspaceFiles.set('docs/spec.md', '# spec v1')
    // Codex 的默认成员先有一次已结算的回答（讨论实例结算即结束）：回到实现时不得把它当「上次结果」装配。
    await sendDeliverAndAnswer(h, { roomId: room.room_id, clientMessageId: 'm-0', body: '@codex 先聊聊', mentions: [CODEX], mode: 'discuss' }, '聊过了。')
    const v = await sendAndDeliver(h, { roomId: room.room_id, clientMessageId: 'm-1', body: '@claude 检视 spec', mentions: [CLAUDE], mode: 'verify', subjectPaths: ['docs/spec.md'] })
    assert.equal(reload(h, v.dispatch_id).state, 'submitted', reload(h, v.dispatch_id).failure_code)
    assert.deepEqual(comboOf(h, v.dispatch_id), [`bci:${v.dispatch_id}`, 'verify', DEV], '检视作为开发实例的起点')
    const fileRef = (reload(h, v.dispatch_id).context_refs ?? []).find(r => r.kind === 'file')
    assert.deepEqual([fileRef?.id, fileRef?.role, typeof fileRef?.sha256], ['docs/spec.md', 'result', 'string'])
    assert.equal((await handoff(h, v.dispatch_id, { action: 'next_member', combo_ref: CODEX_REF, mode: 'implement', instruction: '§3 缺验收', reason: '不通过' })).ok, true)
    await answerAndSettle(h, v.dispatch_id, '不通过：§3 缺验收。')
    const rec = onlyRecommendation(h, v.dispatch_id)
    assert.equal(rec.target_participant_id, defaultMemberIdOf(room.room_id, CODEX_REF), '对象是文件：不改写，按建议组合')
    const r = await confirmed(h, v.dispatch_id, 'c-1')
    assert.equal(reload(h, r).state, 'submitted', reload(h, r).failure_code)
    assert.deepEqual(refs(h, r, 'result'), [['file', 'docs/spec.md']], '被检视文件，不是 Codex 的上次结果')
    assert.deepEqual(refs(h, r, 'verdict'), [['answer', v.dispatch_id]])
    assert.match(promptOf(h, r), /docs\/spec\.md/u)
  } finally { await h.close() }
})

test('检视一次修订文档的历史规划派工：装配成功、冷启动新成员，「这次给了它什么」列出被检视的回答', async () => {
  const h = await createJourneyHarness()
  try {
    const { room } = await openTaskRoom(h, GOAL)
    const plan = await sendDeliverAndAnswer(h, { roomId: room.room_id, clientMessageId: 'm-1', body: '@codex 修订三件套', mentions: [CODEX], mode: 'plan' }, '改好了。')
    const v = await sendAndDeliver(h, { roomId: room.room_id, clientMessageId: 'm-2', body: '@claude 检视', mentions: [CLAUDE], mode: 'verify', subjectDispatchId: plan.dispatch_id })
    assert.equal(reload(h, v.dispatch_id).state, 'submitted', reload(h, v.dispatch_id).failure_code)
    assert.deepEqual(refs(h, v.dispatch_id, 'result'), [['answer', plan.dispatch_id]])
    assert.equal(executionOf(h, v.dispatch_id).cold_start, true)
  } finally { await h.close() }
})

test('检视结束没有结论 → verify_no_verdict 强提醒（计入需要介入）；旧会话建议 rework → 映射为实现并留痕', async () => {
  const h = await createJourneyHarness()
  try {
    const { task, room } = await openTaskRoom(h, GOAL)
    const d = await sendDeliverAndAnswer(h, { roomId: room.room_id, clientMessageId: 'm-1', body: '@codex 实现', mentions: [CODEX], mode: 'implement' }, '好了。')
    const v = await sendDeliverAndAnswer(h, { roomId: room.room_id, clientMessageId: 'm-2', body: '@claude 检视', mentions: [CLAUDE], mode: 'verify', subjectDispatchId: d.dispatch_id }, '看过了。')
    assert.ok(attentionOf(h, room.room_id).some(a => a.code === 'verify_no_verdict' && a.ref.id === v.dispatch_id))
    assert.equal(h.projection.taskList().find(r => r.taskId === task.task_id)?.needsAttention, true)
    const v2 = await sendAndDeliver(h, { roomId: room.room_id, clientMessageId: 'm-3', body: '@claude 再检视', mentions: [CLAUDE], mode: 'verify', subjectDispatchId: d.dispatch_id })
    assert.equal((await handoff(h, v2.dispatch_id, { action: 'next_member', combo_ref: CODEX_REF, mode: 'rework', instruction: '改', reason: '不通过' })).ok, true)
    const s = h.raw.store.list('handoff_suggestions').find(x => x.dispatch_id === v2.dispatch_id)
    assert.deepEqual([s?.args.mode, s?.mode_mapped_from], ['rework', 'rework'])
    await answerAndSettle(h, v2.dispatch_id, '不通过。')
    assert.equal(onlyRecommendation(h, v2.dispatch_id).mode, 'implement')
  } finally { await h.close() }
})

test('F062 不在出边内的建议被拒：develop@2 实现允许 done，建议再实现 → 拒绝并给出可读原因，不生成推荐', async () => {
  const h = await createJourneyHarness()
  try {
    const { room } = await openTaskRoom(h, GOAL)
    const d = await sendAndDeliver(h, { roomId: room.room_id, clientMessageId: 'm-1', body: '@codex 实现', mentions: [CODEX], mode: 'implement' })
    const bad = await handoff(h, d.dispatch_id, { action: 'next_member', combo_ref: CLAUDE_REF, mode: 'implement', instruction: '继续实现', reason: 'r' })
    assert.equal(bad.ok, false)
    assert.match(bad.text, /只能：交给检视/u)
    const done = await handoff(h, d.dispatch_id, { action: 'done', reason: '做完了' })
    assert.equal(done.ok, true)
    await answerAndSettle(h, d.dispatch_id, '好了。')
    assert.equal(h.raw.store.list('dispatches').filter(x => x.parent_dispatch_id === d.dispatch_id).length, 0)
  } finally { await h.close() }
})

test('投影给出行为档案（只读）与默认行为：UI 不 value-import core-domain', async () => {
  const h = await createJourneyHarness()
  try {
    const { room } = await openTaskRoom(h, GOAL)
    const behaviors = h.raw.projection.behaviors()
    // F016 T017：执行可新派（只在验证组合内可用，输入框按 execute-option 置灰）；F062：检视会话原语为 reviewer。
    assert.deepEqual(behaviors.filter(b => b.selectable).map(b => [b.mode, b.label]), [['discuss', '讨论'], ['implement', '实现'], ['verify', '检视'], ['execute', '执行']])
    assert.equal(behaviors.find(b => b.mode === 'verify')?.session, 'reviewer')
    assert.equal(h.raw.projection.defaultBehavior(room.room_id), 'implement')
    await send(h, { roomId: room.room_id, clientMessageId: 'm-1', body: '@codex 实现', mentions: [CODEX], mode: 'implement' })
    assert.equal(h.raw.projection.comboInstances(room.room_id).length, 1)
  } finally { await h.close() }
})
