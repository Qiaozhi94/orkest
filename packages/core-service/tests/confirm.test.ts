/**
 * F005 T019 / FR-005 / IR-002 / IR-004 / AC-005 — 推荐的确认、修改后确认、拒绝与即时过期（design §4「Core 服务」、§5「确认时的重新校验」「并发」）。
 *
 * - 确认按 next_member 规则集校验最终组合与模式；排期推荐未到点 → precondition_changed(not_yet_due)，到点且恢复可确认（DOC-065）；
 * - 原组合失效 → precondition_changed(combo_unknown)；修改后新填未知组合 → unknown_target（DOC-086）；
 * - 目标成员在飞 → member_in_flight、推荐保持 proposed；目标成员已离开 → precondition_changed(member_left)；
 * - 拒绝 / 过期整条重写并写 settled_at；onSubmitted 驱动同 Task 的即时过期；确认与过期竞争只有一方生效。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { defaultMemberIdOf, dispatchStartOperationIdOf, numberedMemberIdOf, reviewerMemberIdOf } from '@qiaozhi/orkest-core-domain'
import type { Dispatch, WorkMode } from '@qiaozhi/orkest-core-domain'

import { CoordinatorService, TaskService } from '../src/logic.ts'
import type { ComboFact, Rejection } from '../src/logic.ts'
import { CLAUDE, CODEX, DEFAULT_FACTS, dispatchHarness } from './support/dispatch-harness.ts'
import { answered, delivered, executionOf, reload } from './support/mode-harness.ts'

type H = Awaited<ReturnType<typeof dispatchHarness>>

async function harness(initial: readonly ComboFact[] = DEFAULT_FACTS) {
  let facts = initial
  const h = await dispatchHarness({ f005: { facts: () => facts } })
  const coordinator = new CoordinatorService({ ...h.f, comboFacts: async () => facts }, h.dispatch)
  coordinator.attach()
  return { h, coordinator, setFacts: (next: readonly ComboFact[]) => { facts = next } }
}

let n = 0
async function recommend(h: H, over: { comboRef?: string; mode?: WorkMode; notBefore?: number; parent?: string } = {}): Promise<Dispatch> {
  const id = `hs-${++n}`
  const r = await h.dispatch.propose({
    roomId: h.room.room_id, origin: 'member_recommended', sourceId: id, comboRef: over.comboRef ?? CLAUDE.comboRef, mode: over.mode ?? 'implement',
    instruction: '接着做', recommendation: { source: 'member', suggestion_id: id, action: over.notBefore === undefined ? 'next_member' : 'pause_until_quota', rule: 'member_handoff', reason: 'r' },
    ...(over.notBefore === undefined ? {} : { notBefore: over.notBefore }), ...(over.parent === undefined ? {} : { parentDispatchId: over.parent }),
  })
  assert.ok(!('ok' in r))
  return r
}
const rejected = (r: Dispatch | Rejection): Rejection => { assert.ok('ok' in r, `预期拒绝，实际 ${(r as Dispatch).state}`); return r }
const accepted = (r: Dispatch | Rejection): Dispatch => { assert.ok(!('ok' in r), 'ok' in r ? `${r.code} ${r.rule ?? ''} ${r.message}` : ''); return r }

test('原样确认：pending_start + accepted_as_is + mode_source user + confirmed_at，交付后 submitted；同键重试返回同一条，异键 not_proposed', async () => {
  const { h, coordinator } = await harness()
  try {
    const rec = await recommend(h)
    const d = accepted(await coordinator.confirm(rec.dispatch_id, { idempotencyKey: 'c-1' }))
    assert.deepEqual([d.state, d.recommendation_outcome, d.mode_source], ['pending_start', 'accepted_as_is', 'user'])
    assert.ok(d.confirmed_at)
    assert.equal(accepted(await coordinator.confirm(rec.dispatch_id, { idempotencyKey: 'c-1' })).dispatch_id, rec.dispatch_id)
    assert.equal(rejected(await coordinator.confirm(rec.dispatch_id, { idempotencyKey: 'c-2' })).code, 'not_proposed')
    await h.elapse()
    assert.equal(reload(h, rec.dispatch_id).state, 'submitted')
  } finally { await h.f.close() }
})

test('修改后确认：accepted_modified + modified_from 记原推荐；改成验证 → 目标重新解析为专职检视成员（F062）', async () => {
  const { h, coordinator } = await harness()
  try {
    const impl = await answered(h, 'm-1', 'implement', '好了。')
    const rec = await recommend(h, { parent: impl.dispatch_id })
    const d = accepted(await coordinator.confirmModified(rec.dispatch_id, { mode: 'verify', instruction: '只验证安装段', idempotencyKey: 'c-1' }))
    assert.deepEqual([d.recommendation_outcome, d.mode, d.instruction], ['accepted_modified', 'verify', '只验证安装段'])
    assert.deepEqual(d.recommendation?.modified_from, { combo_ref: CLAUDE.comboRef, mode: 'implement', instruction: '接着做' })
    assert.equal(d.target_participant_id, reviewerMemberIdOf(h.room.room_id, CLAUDE.comboRef))
  } finally { await h.f.close() }
})

test('F062 FR-006：采纳升级前待确认的开发轨检视推荐时，续用同组合专职检视成员', async () => {
  const { h, coordinator } = await harness()
  try {
    const roomId = h.room.room_id
    const impl = await answered(h, 'm-upgrade-impl', 'implement', '已实现')
    const review = await answered(h, 'm-upgrade-review', 'verify', '已检视', [CODEX.comboRef], { subjectDispatchId: impl.dispatch_id })
    const rec = await recommend(h, { parent: impl.dispatch_id, comboRef: CODEX.comboRef, mode: 'verify' })
    const oldTarget = numberedMemberIdOf(roomId, CODEX.comboRef, rec.dispatch_id)
    await h.f.store.put('dispatches', { ...rec, target_participant_id: oldTarget })

    const confirmed = accepted(await coordinator.confirm(rec.dispatch_id, { idempotencyKey: 'c-upgrade' }))
    assert.deepEqual([confirmed.target_participant_id, confirmed.recommendation_outcome], [review.target_participant_id, 'accepted_as_is'])
    assert.equal(h.f.store.get('participants', oldTarget), undefined, '旧推荐确认时不再创建编号成员')
    await h.elapse()
    assert.equal(reload(h, rec.dispatch_id).state, 'submitted')
    assert.equal(executionOf(h, rec.dispatch_id)!.executor_session_id, executionOf(h, review.dispatch_id)!.executor_session_id)
  } finally { await h.f.close() }
})

test('F062 FR-004 / FR-006：落推荐与确认沿用同一个专职检视成员边界', async () => {
  const { h, coordinator } = await harness()
  try {
    const roomId = h.room.room_id
    const impl = await answered(h, 'm-rec-impl', 'implement', '已实现')
    const reviewerId = reviewerMemberIdOf(roomId, CODEX.comboRef)
    const input = {
      roomId, origin: 'member_recommended' as const, sourceId: 'verify-explicit', parentDispatchId: impl.dispatch_id,
      comboRef: CODEX.comboRef, targetParticipantId: impl.target_participant_id, mode: 'verify' as const, instruction: '独立检视',
      recommendation: { source: 'member', suggestion_id: 'verify-explicit', action: 'next_member', rule: 'member_handoff', reason: '复核实现' } as const,
    }
    const proposed = accepted(await h.dispatch.propose(input))
    assert.equal(proposed.target_participant_id, reviewerId)

    await answered(h, 'm-rec-review', 'verify', '已检视', [CODEX.comboRef], { subjectDispatchId: impl.dispatch_id })
    const rejectedProposal = rejected(await h.dispatch.propose({ ...input, sourceId: 'implement-reviewer', mode: 'implement', targetParticipantId: reviewerId }))
    assert.equal(rejectedProposal.code, 'invalid_input')
    const pending = await recommend(h, { comboRef: CODEX.comboRef, mode: 'implement' })
    const refused = rejected(await coordinator.confirmModified(pending.dispatch_id, { idempotencyKey: 'c-reviewer', participantId: reviewerId }))
    assert.equal(refused.code, 'invalid_input')
    assert.equal(reload(h, pending.dispatch_id).state, 'proposed')
  } finally { await h.f.close() }
})

test('组合的两个码（DOC-086）：原组合已不在清单 → precondition_changed(combo_unknown)；修改后新填未知组合 → unknown_target', async () => {
  const { h, coordinator, setFacts } = await harness()
  try {
    const rec = await recommend(h)
    const unknown = rejected(await coordinator.confirmModified(rec.dispatch_id, { comboRef: 'nope/x/y/z', idempotencyKey: 'c-1' }))
    assert.equal(unknown.code, 'unknown_target')
    setFacts([DEFAULT_FACTS[0]!])
    const gone = rejected(await coordinator.confirm(rec.dispatch_id, { idempotencyKey: 'c-2' }))
    assert.deepEqual([gone.code, gone.rule], ['precondition_changed', 'combo_unknown'])
    assert.equal(reload(h, rec.dispatch_id).state, 'proposed', '被拒的确认不改推荐')
    const moved = accepted(await coordinator.confirmModified(rec.dispatch_id, { comboRef: CODEX.comboRef, idempotencyKey: 'c-3' }))
    assert.equal(moved.target_participant_id, defaultMemberIdOf(h.room.room_id, CODEX.comboRef), '改到仍可用的组合就能派出去')
  } finally { await h.f.close() }
})

test('排期推荐：未到点 → precondition_changed(not_yet_due)；到点且额度恢复 → 可确认（不按 pause_until_quota 的规则校验，DOC-065）', async () => {
  const exhausted: ComboFact = { ...DEFAULT_FACTS[1]!, windows: [{ label: '5h', usedPercent: 100, resetsAt: Date.parse(new Date(0).toISOString()) }] }
  const { h, coordinator, setFacts } = await harness([DEFAULT_FACTS[0]!, exhausted])
  try {
    const due = Date.parse(h.f.now()) + 3_600_000
    const rec = await recommend(h, { notBefore: due })
    const early = rejected(await coordinator.confirm(rec.dispatch_id, { idempotencyKey: 'c-1' }))
    assert.deepEqual([early.code, early.rule], ['precondition_changed', 'not_yet_due'])
    h.f.tick(3_600_000)
    const still = rejected(await coordinator.confirm(rec.dispatch_id, { idempotencyKey: 'c-2' }))
    assert.deepEqual([still.code, still.rule], ['precondition_changed', 'quota_exhausted'], '到点但额度仍不足')
    setFacts(DEFAULT_FACTS)
    assert.equal(accepted(await coordinator.confirm(rec.dispatch_id, { idempotencyKey: 'c-3' })).state, 'pending_start', '恢复后 quota_not_exhausted 不拦')
  } finally { await h.f.close() }
})

test('前提变了：组合不可用 / 只剩一个组合时的验证推荐 → precondition_changed(规则码)', async () => {
  const { h, coordinator, setFacts } = await harness()
  try {
    const rec = await recommend(h)
    setFacts([DEFAULT_FACTS[0]!, { ...DEFAULT_FACTS[1]!, available: false }])
    assert.equal(rejected(await coordinator.confirm(rec.dispatch_id, { idempotencyKey: 'c-1' })).rule, 'combo_unavailable')
    const verify = await recommend(h, { mode: 'verify', comboRef: CODEX.comboRef })
    assert.equal(rejected(await coordinator.confirm(verify.dispatch_id, { idempotencyKey: 'c-2' })).rule, 'verify_single_combo')
  } finally { await h.f.close() }
})

test('目标成员在飞 → member_in_flight，推荐保持 proposed；目标成员已离开 → precondition_changed(member_left)', async () => {
  const { h, coordinator } = await harness()
  try {
    await delivered(h, 'm-1', 'implement', [CLAUDE.comboRef])
    const rec = await recommend(h)
    assert.equal(rejected(await coordinator.confirm(rec.dispatch_id, { idempotencyKey: 'c-1' })).code, 'member_in_flight')
    assert.equal(reload(h, rec.dispatch_id).state, 'proposed')
    const other = await recommend(h, { comboRef: CODEX.comboRef })
    const member = defaultMemberIdOf(h.room.room_id, CODEX.comboRef)
    await h.f.store.put('participants', { participant_id: member, room_id: h.room.room_id, kind: 'agent', combo_ref: CODEX.comboRef, state: 'left', joined_at: h.f.now(), left_at: h.f.now() })
    const left = rejected(await coordinator.confirm(other.dispatch_id, { idempotencyKey: 'c-2' }))
    assert.deepEqual([left.code, left.rule], ['precondition_changed', 'member_left'])
  } finally { await h.f.close() }
})

test('拒绝：cancelled + rejected + settled_at，幂等；拒绝之后确认 → not_proposed', async () => {
  const { h, coordinator } = await harness()
  try {
    const rec = await recommend(h)
    const d = accepted(await coordinator.reject(rec.dispatch_id))
    assert.deepEqual([d.state, d.recommendation_outcome], ['cancelled', 'rejected'])
    assert.ok(d.settled_at)
    assert.deepEqual(accepted(await coordinator.reject(rec.dispatch_id)), d)
    assert.equal(rejected(await coordinator.confirm(rec.dispatch_id, { idempotencyKey: 'c-1' })).code, 'not_proposed')
    assert.deepEqual(coordinator.listPending(h.room.room_id), [])
  } finally { await h.f.close() }
})

test('onSubmitted 即时过期：同 Task 有新提交 → 更早落下的推荐过期（settled_at）；更晚落下的不受影响', async () => {
  const { h, coordinator } = await harness()
  try {
    const old = await recommend(h)
    assert.deepEqual(coordinator.listPending(h.room.room_id).map(d => d.dispatch_id), [old.dispatch_id])
    const other = await new TaskService(h.f).createTask({ goal: '另一件事', idempotencyKey: 'k-other' })
    const elsewhere = accepted(await h.dispatch.propose({
      roomId: other.room.room_id, origin: 'member_recommended', sourceId: 'hs-elsewhere', comboRef: CLAUDE.comboRef, mode: 'implement', instruction: 'x',
      recommendation: { source: 'member', suggestion_id: 'hs-elsewhere', action: 'next_member', rule: 'member_handoff', reason: 'r' },
    }))
    h.f.tick()
    await delivered(h, 'm-1', 'discuss', [CODEX.comboRef])
    await h.dispatch.idle()
    const expired = reload(h, old.dispatch_id)
    assert.deepEqual([expired.state, expired.recommendation_outcome], ['cancelled', 'expired'])
    assert.ok(expired.settled_at)
    assert.equal(reload(h, elsewhere.dispatch_id).state, 'proposed', '别的 Task 的推荐不受影响')
    h.f.tick()
    const fresh = await recommend(h)
    assert.equal(reload(h, fresh.dispatch_id).state, 'proposed')
  } finally { await h.f.close() }
})

test('确认与过期竞争：只有一方生效——先过期则确认得 not_proposed；先确认则过期不改写', async () => {
  const { h, coordinator } = await harness()
  try {
    const a = await recommend(h)
    const [expire, confirm] = await Promise.all([h.dispatch.closeRecommendation(a.dispatch_id, 'expire'), coordinator.confirm(a.dispatch_id, { idempotencyKey: 'c-1' })])
    const final = reload(h, a.dispatch_id)
    if (final.recommendation_outcome === 'expired') assert.equal(rejected(confirm).code, 'not_proposed')
    else { assert.equal(final.recommendation_outcome, 'accepted_as_is'); assert.equal(rejected(expire).code, 'not_proposed', '后到的一方收到 not_proposed（F005-CODE-016）') }

    const b = await recommend(h, { comboRef: CODEX.comboRef })
    accepted(await coordinator.confirm(b.dispatch_id, { idempotencyKey: 'c-2' }))
    assert.equal(rejected(await h.dispatch.closeRecommendation(b.dispatch_id, 'expire')).code, 'not_proposed', 'F005-CODE-016：已确认的推荐不能再过期')
    assert.equal(rejected(await h.dispatch.closeRecommendation(b.dispatch_id, 'reject')).code, 'not_proposed', '也不能再拒绝 / 取消排期')
    assert.deepEqual([reload(h, b.dispatch_id).state, reload(h, b.dispatch_id).recommendation_outcome], ['pending_start', 'accepted_as_is'])
  } finally { await h.f.close() }
})

test('F005-CODE-003：队列外预检之后目标成员才进入在飞 → startProposed 在队列内复查，返回 member_in_flight、推荐保持 proposed、不开 operation', async () => {
  const { h } = await harness()
  try {
    const rec = await recommend(h)
    // 预检已通过之后（这里直接跳过预检），用户对同一成员派了一次工
    await delivered(h, 'm-1', 'implement', [CLAUDE.comboRef])
    const r = rejected(await h.dispatch.startProposed(rec.dispatch_id, { idempotencyKey: 'c-1' }))
    assert.equal(r.code, 'member_in_flight')
    assert.equal(reload(h, rec.dispatch_id).state, 'proposed')
    assert.equal(h.f.operations.get(dispatchStartOperationIdOf(rec.dispatch_id)), undefined, '不留 operation，之后可正常确认')
  } finally { await h.f.close() }
})

test('F005-CODE-016：同一动作重复才幂等返回原记录；拒绝一条已过期的推荐（后到一方）→ not_proposed', async () => {
  const { h, coordinator } = await harness()
  try {
    const rec = await recommend(h)
    const first = accepted(await coordinator.reject(rec.dispatch_id))
    assert.deepEqual(accepted(await coordinator.reject(rec.dispatch_id)), first, '重复拒绝：幂等')
    const other = await recommend(h, { comboRef: CODEX.comboRef })
    accepted(await h.dispatch.closeRecommendation(other.dispatch_id, 'expire'))
    assert.equal(rejected(await coordinator.reject(other.dispatch_id)).code, 'not_proposed')
    assert.equal(rejected(await coordinator.cancelSchedule(other.dispatch_id)).code, 'not_proposed')
  } finally { await h.f.close() }
})
