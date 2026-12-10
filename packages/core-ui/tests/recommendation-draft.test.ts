/**
 * F033 T043 / FR-013 / AC-013 —— 推荐即草稿：只取排序第一的、已到点的 proposed 推荐；排期到点前不进草稿；目标成员已在 Room 按成员 @、
 * 否则按组合 @；检视目标带警示；带推荐关联发送只在恰好 @ 一位成员时成立。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { DRAFT_VERIFY_WARNING, draftOf, liveLinkOf, pendingRecommendationsOf, recommendationIdForSend } from '../src/client/draft-model.ts'

const NOW = Date.parse('2026-10-05T08:00:00.000Z')
const rec = (id: string, patch: Record<string, unknown> = {}) => ({
  dispatch_id: id, origin: 'member_recommended', state: 'proposed', created_at: `2026-10-05T07:00:0${id.slice(-1)}.000Z`, target_participant_id: 'par_x',
  combo_snapshot: { combo_ref: 'codex//gpt-6', combo_label: 'Codex · gpt-6', executor_id: 'codex' }, instruction: `给下一成员的信息 ${id}`, mode: 'implement', parent_dispatch_id: 'dsp_p', ...patch,
}) as never
const parent = { dispatch_id: 'dsp_p', origin: 'user', state: 'settled', created_at: '2026-10-05T06:00:00.000Z', combo_snapshot: { combo_label: 'Claude · opus' } } as never
const view = (dispatches: unknown[], participants: unknown[] = []) => ({ dispatches, participants }) as never

test('只取排序第一的待确认推荐；排期到点前不进草稿；已处理的不算', () => {
  const v = view([parent, rec('r2'), rec('r1'), rec('r3', { not_before: '2026-10-05T09:00:00.000Z' }), rec('r4', { state: 'cancelled' })])
  assert.deepEqual(pendingRecommendationsOf(v, NOW).map(d => d.dispatch_id), ['r1', 'r2'])
  const d = draftOf(v, NOW)
  assert.deepEqual([d?.recommendationId, d?.body, d?.mode, d?.note], ['r1', '给下一成员的信息 r1', 'implement', '草稿来自成员 Claude · opus 的建议'])
  assert.equal(draftOf(v, NOW, 'r2')?.recommendationId, 'r2', '「放进输入框」可点名另一条')
  assert.equal(draftOf(view([rec('r3', { not_before: '2026-10-05T07:59:00.000Z' })]), NOW)?.recommendationId, 'r3', '到点后进草稿')
  assert.equal(draftOf(view([]), NOW), undefined)
})

test('目标：Room 里已有活跃成员 → 按成员 @；否则按组合 @（确认时由 Core 建默认成员）', () => {
  const asMember = draftOf(view([rec('r1')], [{ participant_id: 'par_x', kind: 'agent', state: 'active', combo_ref: 'codex//gpt-6' }]), NOW)
  assert.deepEqual([asMember?.target.key, asMember?.target.mention], ['p:par_x', { participantId: 'par_x' }])
  const asCombo = draftOf(view([rec('r1')]), NOW)
  assert.deepEqual([asCombo?.target.key, asCombo?.target.mention], ['c:codex//gpt-6', { comboRef: 'codex//gpt-6' }])
})

test('目标是检视 → 草稿带警示；协调分析来源写明', () => {
  assert.equal(draftOf(view([rec('r1', { mode: 'verify' })]), NOW)?.warning, DRAFT_VERIFY_WARNING)
  assert.equal(draftOf(view([rec('r1')]), NOW)?.warning, undefined)
  assert.equal(draftOf(view([rec('r1', { origin: 'coordinator_recommended', recommendation: { source: 'coordinator' } })]), NOW)?.note, '草稿来自协调分析的建议')
})

test('带推荐关联发送：关联过且恰好 @ 一位成员才带；@ 删光或多选 → 不关联（按普通消息发出）', () => {
  assert.equal(recommendationIdForSend('r1', 1, ['r1']), 'r1')
  assert.equal(recommendationIdForSend('r1', 0, ['r1']), undefined)
  assert.equal(recommendationIdForSend('r1', 2, ['r1']), undefined)
  assert.equal(recommendationIdForSend(undefined, 1, ['r1']), undefined)
})

test('F033-CODE-010：草稿换成另一条推荐、旧推荐被拒后，关联失效——发送不再带旧 recommendationId', () => {
  // A、B 两条待确认，A 进草稿（linked = r1），用户改了正文；A 被拒 → 草稿换成 B，但 linked 仍是 r1。
  const before = view([parent, rec('r1'), rec('r2')])
  const pendingBefore = pendingRecommendationsOf(before, NOW).map(d => d.dispatch_id)
  assert.equal(recommendationIdForSend('r1', 1, pendingBefore), 'r1', '仍待确认时照常带关联')
  const after = view([parent, rec('r1', { state: 'rejected' }), rec('r2')])
  const pendingAfter = pendingRecommendationsOf(after, NOW).map(d => d.dispatch_id)
  assert.equal(draftOf(after, NOW)?.recommendationId, 'r2', '草稿已换成 B')
  assert.equal(liveLinkOf('r1', pendingAfter), undefined, '旧关联失效（composer 据此清掉 linked）')
  assert.equal(recommendationIdForSend('r1', 1, pendingAfter), undefined, '按普通消息发出，不报 not_proposed')
  // 过期 / 已确认同理；关联指向的仍待确认则保留。
  for (const state of ['expired', 'settled', 'cancelled']) {
    const ids = pendingRecommendationsOf(view([rec('r1', { state }), rec('r2')]), NOW).map(d => d.dispatch_id)
    assert.equal(recommendationIdForSend('r1', 1, ids), undefined, state)
  }
  assert.equal(liveLinkOf('r2', pendingAfter), 'r2')
  assert.equal(liveLinkOf(undefined, pendingAfter), undefined)
})

