/**
 * F005 T013 / FR-008 / AC-007 — 并行组仲裁（design §5「仲裁」、DQ-005 / DQ-027，DOC-068）。批量场景：三成员同批终态。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { arbitrate, suggestionDisplayOrder } from '../src/index.ts'
import type { ArbitrationMember, LandingSuggestion, SuggestionFacts } from '../src/index.ts'

const A = 'codex/cli-login/gpt-5-codex/medium'
const B = 'claude-code/cli-login/claude-sonnet-4-5/high'
const C = 'claude-code/cli-login/claude-haiku-4-5/low'
const RESET = 1_790_003_600_000

const facts: SuggestionFacts = {
  combos: [A, B, C].map(comboRef => ({ comboRef, available: true, rateLimits: true, windows: [{ label: '5h', usedPercent: 10, resetsAt: RESET }] })),
  tiers: new Map(),
}
let seq = 0
const sug = (verdict: LandingSuggestion['verdict'], args: LandingSuggestion['args'], reasons: LandingSuggestion['reasons'] = []): LandingSuggestion & { createdAt: number } =>
  ({ id: `s${++seq}`, callSeq: seq, verdict, args, reasons, createdAt: seq })
const member = (dispatchId: string, order: number, suggestions: (LandingSuggestion & { createdAt: number })[], overrides: Partial<ArbitrationMember> = {}): ArbitrationMember =>
  ({ dispatchId, order, state: 'settled', comboRef: A, label: dispatchId, mode: 'research', suggestions, ...overrides })

const next = (combo_ref: string, mode: 'implement' | 'verify' | 'plan', instruction?: string) =>
  sug('accepted', { action: 'next_member', combo_ref, mode, reason: `${mode} by ${combo_ref}`, ...(instruction === undefined ? {} : { instruction }) })
const done = () => sug('accepted', { action: 'done', reason: '无' })

test('没有任何 settled 成员（全员 failed / cancelled）→ 什么都不做（DOC-068：空集不得触发协调）', () => {
  const out = arbitrate({ groupId: 'g', members: [member('d1', 1, [], { state: 'failed' }), member('d2', 2, [], { state: 'cancelled' })], facts })
  assert.deepEqual(out.decision, { kind: 'skip' })
})

test('K=0：全部 done → 汇总 nothing_next；有人没建议 → 汇总 no_suggestion', () => {
  assert.deepEqual(arbitrate({ groupId: 'g', members: [member('d1', 1, [done()]), member('d2', 2, [done()])], facts }).decision, { kind: 'summary', code: 'member_done_nothing_next' })
  assert.deepEqual(arbitrate({ groupId: 'g', members: [member('d1', 1, [done()]), member('d2', 2, [])], facts }).decision, { kind: 'summary', code: 'member_done_no_suggestion' })
})

test('K=0 且每个 settled 成员都满足情形 ④（被拒建议每条都带额度不可用码）→ 整组一次协调，subject = 组内最早派工', () => {
  const quota = (code: 'quota_exhausted' | 'no_reset_time') => sug('rejected', { action: 'next_member', combo_ref: B, mode: 'verify', reason: 'r' }, [code])
  const out = arbitrate({ groupId: 'g', members: [member('late', 2, [quota('quota_exhausted')]), member('early', 1, [quota('no_reset_time')]), member('failed', 0, [], { state: 'failed' })], facts })
  assert.deepEqual(out.decision, { kind: 'quota_replan', subjectDispatchId: 'early' })
  const one = arbitrate({ groupId: 'g', members: [member('a', 1, [quota('quota_exhausted')]), member('b', 2, [])], facts })
  assert.equal(one.decision.kind, 'summary', '有一个成员不满足 ④ 就不整组协调')
})

test('K=1（三成员同批：一人建议、其余 done / 无建议）→ 合并推荐，取最早指令，其余指令拼进理由，父派工为组内最早派工', () => {
  const s1 = next(B, 'verify', '先验证安装步骤')
  const s2 = next(B, 'verify', '再看 Windows')
  const out = arbitrate({ groupId: 'g', members: [member('d2', 2, [s2]), member('d1', 1, [s1]), member('d3', 3, [done()])], facts })
  assert.equal(out.decision.kind, 'merge')
  if (out.decision.kind !== 'merge') return
  assert.equal(out.decision.parentDispatchId, 'd1')
  assert.equal(out.decision.args.instruction, '先验证安装步骤')
  assert.match(out.decision.args.reason, /另见 d2：再看 Windows/u)
  assert.deepEqual(out.decision.suggestionIds, [s1.id, s2.id])
  assert.deepEqual(out.lapses, [])
})

test('K=1 落库前重新校验不通过 → 参与合并的建议都记 lapsed，按 K=0 处理', () => {
  const offline: SuggestionFacts = { ...facts, combos: facts.combos.map(c => (c.comboRef === B ? { ...c, available: false } : c)) }
  const s1 = next(B, 'implement')
  const s2 = next(B, 'implement')
  const out = arbitrate({ groupId: 'g', members: [member('d1', 1, [s1]), member('d2', 2, [s2])], facts: offline })
  assert.deepEqual(out.lapses.map(l => l.suggestionId).sort(), [s1.id, s2.id].sort())
  assert.equal(out.decision.kind, 'summary')
})

test('K≥2 → 冲突交给协调者；候选展示顺序：Room 偏好（prefer 前、avoid 后）→ 模式自然后继 → 提出时间；只排序不选定', () => {
  const sA = next(A, 'plan')
  const sB = next(B, 'verify')
  const sC = next(C, 'implement')
  const members = [member('d1', 1, [sA], { mode: 'implement' }), member('d2', 2, [sB], { mode: 'implement' }), member('d3', 3, [sC], { mode: 'implement' })]
  const plain = arbitrate({ groupId: 'g', members, facts })
  assert.deepEqual(plain.decision, { kind: 'conflict', subjectDispatchId: 'd1', suggestionIds: [sB.id, sA.id, sC.id] }, 'implement 的自然后继是 verify，其余按提出时间')
  const preferred = arbitrate({ groupId: 'g', members, facts, routing: { prefer: [C], avoid: [B] } })
  assert.equal(preferred.decision.kind === 'conflict' ? preferred.decision.suggestionIds.join(',') : '', [sC.id, sA.id, sB.id].join(','))
})

test('恰好两种不同的非 done 建议即冲突（K = 2），不合并', () => {
  const out = arbitrate({ groupId: 'g', members: [member('d1', 1, [next(A, 'implement')]), member('d2', 2, [next(B, 'verify')])], facts })
  assert.equal(out.decision.kind, 'conflict')
})

test('规范化：同一 (action, combo_ref, mode) 的不同理由算一种；done 不算种类', () => {
  const out = arbitrate({ groupId: 'g', members: [member('d1', 1, [next(B, 'verify', 'x')]), member('d2', 2, [next(B, 'verify', 'y')]), member('d3', 3, [done()])], facts })
  assert.equal(out.decision.kind, 'merge')
})

test('F005-CODE-004：K=1 合并的重新校验以「提出建议的成员」的组合为建议者组合，不是组内最早的 settled 派工', () => {
  const tiers = new Map([[A, 'economy' as const], [B, 'strong' as const], [C, 'standard' as const]])
  const down = sug('accepted', { action: 'suggest_downgrade', combo_ref: C, mode: 'verify', reason: '降一档验证' })
  const out = arbitrate({
    groupId: 'g', facts: { ...facts, tiers, suggesterComboRef: A },
    members: [member('earliest', 1, [done()], { comboRef: A }), member('suggester', 2, [down], { comboRef: B })],
  })
  assert.equal(out.decision.kind, 'merge', 'B(strong) → C(standard) 是降档；拿最早成员 A(economy) 比会误判 downgrade_not_lower')
  assert.deepEqual(out.lapses, [])
})

test('F005-CODE-019：冲突送给协调者的是各 settled 成员最后一条 accepted 建议——done 也送（排在非 done 之后）', () => {
  const sA = next(A, 'plan')
  const sB = next(B, 'verify')
  const sDone = done()
  const out = arbitrate({ groupId: 'g', members: [member('d1', 1, [sA], { mode: 'implement' }), member('d2', 2, [sB], { mode: 'implement' }), member('d3', 3, [sDone])], facts })
  assert.equal(out.decision.kind, 'conflict')
  if (out.decision.kind !== 'conflict') return
  assert.deepEqual(out.decision.suggestionIds, [sB.id, sA.id, sDone.id])
})

test('F005-CODE-022：K=1 的排期合并带 not_before；合并重新校验不通过且全是额度原因 → 转整组 ④（不是汇总）', () => {
  const tiers = new Map([[A, 'strong' as const], [B, 'standard' as const], [C, 'economy' as const]])
  const exhausted: SuggestionFacts = { ...facts, tiers, combos: facts.combos.map(c => (c.comboRef === B ? { ...c, windows: [{ label: '5h', usedPercent: 100, resetsAt: RESET }] } : c)) }
  const pause = () => sug('accepted', { action: 'pause_until_quota', combo_ref: B, mode: 'implement', reason: '等额度' })
  const merged = arbitrate({ groupId: 'g', facts: exhausted, members: [member('d1', 1, [pause()]), member('d2', 2, [pause()])] })
  assert.equal(merged.decision.kind, 'merge')
  if (merged.decision.kind === 'merge') assert.equal(merged.decision.notBefore, RESET)

  const next1 = sug('accepted', { action: 'next_member', combo_ref: B, mode: 'verify', reason: 'r' })
  const next2 = sug('accepted', { action: 'next_member', combo_ref: B, mode: 'verify', reason: 'r' })
  const lapsed = arbitrate({ groupId: 'g', facts: exhausted, members: [member('d1', 1, [next1]), member('d2', 2, [next2])] })
  assert.deepEqual(lapsed.lapses.map(l => l.codes), [['quota_exhausted'], ['quota_exhausted']])
  assert.deepEqual(lapsed.decision, { kind: 'quota_replan', subjectDispatchId: 'd1' }, '失效原因全是额度不可用 → 整组 ④')
})

test('F005-CODE-026：展示顺序里 done 一律排在非 done 之后（先于偏好 / 自然后继 / 提出时间），done 之间按提出时间', () => {
  const at = (item: string, action: 'done' | 'next_member', createdAt: number) => ({
    item, createdAt, args: action === 'done' ? { action, reason: 'r' } : { action, combo_ref: 'codex/cli-login/gpt-5-codex/medium', mode: 'plan' as const, reason: 'r' },
  })
  assert.deepEqual(
    suggestionDisplayOrder([at('done-1', 'done', 1), at('plan', 'next_member', 3), at('done-0', 'done', 0)], { prefer: [], avoid: ['codex/cli-login/gpt-5-codex/medium'] }),
    ['plan', 'done-0', 'done-1'],
    '被 avoid 的非 done 建议仍排在 done 之前',
  )
})

test('F033 T038：合并键用映射后的行为——plan 与 implement 算同一种，合并后的建议写实现；自然后继由「开发」出边推出（检视 → 实现）', () => {
  const out = arbitrate({ groupId: 'g', members: [member('d1', 1, [next(B, 'plan')]), member('d2', 2, [next(B, 'implement')])], facts })
  assert.equal(out.decision.kind, 'merge')
  if (out.decision.kind === 'merge') assert.equal(out.decision.args.mode, 'implement')
  const sV = next(A, 'verify')
  const sI = next(B, 'implement')
  const order = arbitrate({ groupId: 'g', members: [member('d1', 1, [sV], { mode: 'verify' }), member('d2', 2, [sI], { mode: 'verify' })], facts })
  assert.deepEqual(order.decision, { kind: 'conflict', subjectDispatchId: 'd1', suggestionIds: [sI.id, sV.id] }, '检视的自然后继是实现（不通过回到实现）')
})
