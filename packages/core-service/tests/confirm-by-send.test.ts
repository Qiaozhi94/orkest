/**
 * F033 T042（`FR-013`, `AC-013`；design §2「C 组：推荐草稿」）：推荐即输入框草稿，带推荐关联发出即确认。
 *
 * - `SendInput.recommendationId?`：一律走「修改后确认」路径，指令以输入框为准（不会被静默丢掉）；
 * - `recommendation_outcome` 只看成员 / 组合 / 行为 / 上下文范围：都没改 → accepted_as_is（只改指令仍是原样），改了任一 → accepted_modified；
 *   指令差异只记 `modified_from.instruction`；
 * - 确认先写一条「我」的消息（id 由派工 id 派生），派工的 source_message_id 指向它；
 * - 目标是检视时派工记 `instruction_origin: 'member_draft'`。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { confirmMessageIdOf, userParticipantIdOf } from '@qiaozhi/orkest-core-domain'
import type { Dispatch, WorkMode } from '@qiaozhi/orkest-core-domain'

import { CoordinatorService, startDispatch } from '../src/logic.ts'
import type { SendInput, SendResult } from '../src/logic.ts'
import { CLAUDE, CODEX, DEFAULT_FACTS, dispatchHarness } from './support/dispatch-harness.ts'
import { answered, reload } from './support/mode-harness.ts'

type H = Awaited<ReturnType<typeof dispatchHarness>>

async function harness() {
  const h = await dispatchHarness({ f005: { facts: () => DEFAULT_FACTS } })
  const coordinator = new CoordinatorService({ ...h.f, comboFacts: async () => DEFAULT_FACTS }, h.dispatch)
  h.dispatch.setRecommendationConfirmer(input => coordinator.confirmBySend(input))
  return { h, coordinator }
}

let n = 0
async function recommend(h: H, over: { comboRef?: string; mode?: WorkMode; parent?: string; instruction?: string } = {}): Promise<Dispatch> {
  const id = `hs-${++n}`
  const r = await h.dispatch.propose({
    roomId: h.room.room_id, origin: 'member_recommended', sourceId: id, comboRef: over.comboRef ?? CLAUDE.comboRef, mode: over.mode ?? 'implement',
    instruction: over.instruction ?? '补 Windows 安装段', recommendation: { source: 'member', suggestion_id: id, action: 'next_member', rule: 'member_handoff', reason: 'r' },
    ...(over.parent === undefined ? {} : { parentDispatchId: over.parent }),
  })
  assert.ok(!('ok' in r))
  return r
}
const sendDraft = (h: H, rec: Dispatch, extra: Partial<SendInput> = {}, id = 'm-draft'): Promise<SendResult> =>
  h.dispatch.send({ roomId: h.room.room_id, clientMessageId: id, body: rec.instruction, mentions: [{ comboRef: rec.combo_snapshot.combo_ref ?? '' }], recommendationId: rec.dispatch_id, ...extra })
const ok = (r: SendResult) => { assert.ok(r.ok, r.ok ? '' : `${r.code}: ${r.message}`); return r }

test('原样发出草稿 → accepted_as_is；时间线出现一条「我」的消息与对应派工，source_message_id 指向它', async () => {
  const { h } = await harness()
  try {
    const rec = await recommend(h)
    const r = ok(await sendDraft(h, rec))
    const d = reload(h, rec.dispatch_id)
    assert.deepEqual([d.state, d.recommendation_outcome, d.instruction], ['pending_start', 'accepted_as_is', '补 Windows 安装段'])
    const messageId = confirmMessageIdOf(rec.dispatch_id)
    assert.equal(d.source_message_id, messageId)
    assert.deepEqual([r.message.message_id, r.message.body, r.message.author_participant_id], [messageId, '补 Windows 安装段', userParticipantIdOf(h.room.room_id)])
    assert.deepEqual(r.dispatches.map(x => x.dispatch_id), [rec.dispatch_id])
    assert.deepEqual(r.message.mentions, [d.target_participant_id])
  } finally { await h.f.close() }
})

test('只改指令仍是原样采纳：指令以输入框为准，差异只记 modified_from.instruction', async () => {
  const { h } = await harness()
  try {
    const rec = await recommend(h)
    ok(await sendDraft(h, rec, { body: '补 Windows 与 macOS 安装段' }))
    const d = reload(h, rec.dispatch_id)
    assert.deepEqual([d.recommendation_outcome, d.instruction], ['accepted_as_is', '补 Windows 与 macOS 安装段'])
    assert.equal(d.recommendation?.modified_from?.instruction, '补 Windows 安装段')
    assert.equal(h.f.store.get('messages', confirmMessageIdOf(rec.dispatch_id))?.body, '补 Windows 与 macOS 安装段')
  } finally { await h.f.close() }
})

test('改成员 / 组合、改行为、改上下文范围 → accepted_modified', async () => {
  const { h } = await harness()
  try {
    const impl = await answered(h, 'm-0', 'implement', '好了。')
    const byCombo = await recommend(h)
    ok(await sendDraft(h, byCombo, { mentions: [{ comboRef: CODEX.comboRef }] }, 'm-1'))
    assert.deepEqual([reload(h, byCombo.dispatch_id).recommendation_outcome, reload(h, byCombo.dispatch_id).combo_snapshot.combo_ref], ['accepted_modified', CODEX.comboRef])
    await h.dispatch.cancelPendingStart(byCombo.dispatch_id)
    const byMode = await recommend(h, { parent: impl.dispatch_id })
    ok(await sendDraft(h, byMode, { mode: 'verify' }, 'm-2'))
    assert.equal(reload(h, byMode.dispatch_id).recommendation_outcome, 'accepted_modified')
    await h.dispatch.cancelPendingStart(byMode.dispatch_id)
    const byScope = await recommend(h)
    ok(await sendDraft(h, byScope, { override: { expanded: true } }, 'm-3'))
    const scoped = reload(h, byScope.dispatch_id)
    assert.deepEqual([scoped.recommendation_outcome, scoped.context_policy?.overridden, scoped.context_policy?.direction], ['accepted_modified', true, 'expanded'])
  } finally { await h.f.close() }
})

test('带推荐关联却 @ 了零个或多位成员 → invalid_input（客户端此时不该带关联），推荐保持 proposed', async () => {
  const { h } = await harness()
  try {
    const rec = await recommend(h)
    for (const mentions of [[], [{ comboRef: CLAUDE.comboRef }, { comboRef: CODEX.comboRef }]]) {
      const r = await sendDraft(h, rec, { mentions }, `m-${mentions.length}`)
      assert.equal(r.ok ? 'ok' : r.code, 'invalid_input')
    }
    assert.equal(reload(h, rec.dispatch_id).state, 'proposed')
  } finally { await h.f.close() }
})

test('同一客户端消息 id 重试返回同一结果（幂等键 = 客户端消息 id）', async () => {
  const { h } = await harness()
  try {
    const rec = await recommend(h)
    const first = ok(await sendDraft(h, rec))
    const again = ok(await sendDraft(h, rec))
    assert.equal(again.message.message_id, first.message.message_id)
    assert.equal(h.f.store.list('messages').filter(m => m.message_id === first.message.message_id).length, 1)
  } finally { await h.f.close() }
})

test('目标是检视的成员草稿：派工记 instruction_origin = member_draft；实现草稿不记', async () => {
  const { h } = await harness()
  try {
    const impl = await answered(h, 'm-0', 'implement', '好了。')
    const rec = await recommend(h, { mode: 'verify', parent: impl.dispatch_id, instruction: '检视安装段' })
    ok(await sendDraft(h, rec, {}, 'm-1'))
    assert.equal(reload(h, rec.dispatch_id).instruction_origin, 'member_draft')
    await h.dispatch.cancelPendingStart(rec.dispatch_id)
    const impl2 = await recommend(h, { comboRef: CODEX.comboRef })
    ok(await sendDraft(h, impl2, {}, 'm-2'))
    assert.equal(reload(h, impl2.dispatch_id).instruction_origin, undefined)
  } finally { await h.f.close() }
})

test('生产启动顺序装配了按推荐发送：startDispatch 之后 send 带 recommendationId 即确认', async () => {
  const h = await dispatchHarness({ f005: { facts: () => DEFAULT_FACTS } })
  const started = await startDispatch(h.dispatch, h.f, { comboFacts: async () => DEFAULT_FACTS })
  try {
    const rec = await recommend(h)
    ok(await sendDraft(h, rec))
    assert.equal(reload(h, rec.dispatch_id).state, 'pending_start')
  } finally { started.stop(); await h.f.close() }
})

/** 在 Room 里放一位同组合的另一成员（成员记录直接写入：编号成员的来源不影响这里的断言）。 */
async function addMember(h: H, id: string, comboRef: string, state: 'active' | 'left' = 'active'): Promise<void> {
  await h.f.store.put('participants', { participant_id: id, room_id: h.room.room_id, kind: 'agent', combo_ref: comboRef, state, joined_at: h.f.now() })
}

test('F033-CODE-008：同组合内把 @ 换成另一位成员 → 派给它，记 accepted_modified', async () => {
  const { h } = await harness()
  try {
    const rec = await recommend(h)
    await addMember(h, 'par-claude-2', CLAUDE.comboRef)
    ok(await sendDraft(h, rec, { mentions: [{ participantId: 'par-claude-2' }] }))
    const d = reload(h, rec.dispatch_id)
    assert.deepEqual([d.state, d.target_participant_id, d.recommendation_outcome], ['pending_start', 'par-claude-2', 'accepted_modified'])
  } finally { await h.f.close() }
})

test('F033-CODE-008：@ 原目标成员本人 → 仍是原样采纳', async () => {
  const { h } = await harness()
  try {
    const rec = await recommend(h)
    await addMember(h, rec.target_participant_id, CLAUDE.comboRef)
    ok(await sendDraft(h, rec, { mentions: [{ participantId: rec.target_participant_id }] }))
    const d = reload(h, rec.dispatch_id)
    assert.deepEqual([d.target_participant_id, d.recommendation_outcome], [rec.target_participant_id, 'accepted_as_is'])
  } finally { await h.f.close() }
})

test('F033-CODE-008：原作者已离开、草稿退回按组合 @ → 派给该组合的默认成员，不被 member_left 拒绝', async () => {
  const { h } = await harness()
  try {
    const rec = await recommend(h)
    // 「回到原作者」形态：推荐目标是一位具体成员，且他已离开 Room。
    await addMember(h, 'par-author', CLAUDE.comboRef, 'left')
    await h.f.store.put('dispatches', { ...reload(h, rec.dispatch_id), target_participant_id: 'par-author' })
    const r = await sendDraft(h, rec)
    ok(r)
    const d = reload(h, rec.dispatch_id)
    assert.equal(d.state, 'pending_start')
    assert.notEqual(d.target_participant_id, 'par-author')
    assert.equal(d.recommendation_outcome, 'accepted_modified')
  } finally { await h.f.close() }
})

test('F033-CODE-018：确认时带的旧值行为（plan / rework）先映射为实现，不写进新派工', async () => {
  const { h, coordinator } = await harness()
  try {
    const rec = await recommend(h, { mode: 'verify' })
    const d = await coordinator.confirmModified(rec.dispatch_id, { idempotencyKey: 'k-legacy', mode: 'rework' as WorkMode })
    assert.ok(!('ok' in d), 'ok' in d ? d.message : '')
    assert.equal(reload(h, rec.dispatch_id).mode, 'implement')
  } finally { await h.f.close() }
})
