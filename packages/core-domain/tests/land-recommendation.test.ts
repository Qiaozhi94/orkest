/**
 * F005 T009 / FR-003 / AC-003 — 派工结算时落推荐（design §5「建议与落推荐」、DQ-025）。
 *
 * settled 才落、每派工至多一条；failed / cancelled 不落；并行组交给仲裁；**先取建议后看可用性**；
 * 结束时重新校验不通过 → 先把建议改记 lapsed 再按无建议处理（DOC-064）；已 lapsed 的不再重新校验；
 * rejected / lapsed 建议每条都带额度不可用码 → 协调（情形 ④），quota_not_exhausted 不触发。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { landRecommendation } from '../src/index.ts'
import type { LandingInput, LandingSuggestion, SuggestionFacts } from '../src/index.ts'

const A = 'codex/cli-login/gpt-5-codex/medium'
const B = 'claude-code/cli-login/claude-sonnet-4-5/high'
const RESET = 1_790_003_600_000

const facts = (bWindows = [{ label: '5h', usedPercent: 20, resetsAt: RESET }]): SuggestionFacts => ({
  combos: [
    { comboRef: A, available: true, rateLimits: true, windows: [{ label: '5h', usedPercent: 10, resetsAt: RESET }] },
    { comboRef: B, available: true, rateLimits: true, windows: bWindows },
  ],
  tiers: new Map(),
  suggesterComboRef: A,
})

const suggestion = (id: string, seq: number, verdict: LandingSuggestion['verdict'], args: LandingSuggestion['args'], reasons: LandingSuggestion['reasons'] = []): LandingSuggestion =>
  ({ id, callSeq: seq, verdict, args, reasons })

function input(overrides: Partial<LandingInput> = {}): LandingInput {
  return {
    dispatch: { dispatchId: 'd-1', roomId: 'room-1', state: 'settled', inParallelGroup: false },
    suggestions: [],
    hostToolsAvailable: ['handoff'],
    facts: facts(),
    ...overrides,
  }
}

test('settled + 最后一条 accepted 建议（重新校验通过）→ 落推荐；最后一次为准，superseded 忽略', () => {
  const out = landRecommendation(input({
    suggestions: [
      suggestion('s1', 1, 'superseded', { action: 'next_member', combo_ref: A, mode: 'implement', reason: '先前' }),
      suggestion('s2', 2, 'accepted', { action: 'next_member', combo_ref: B, mode: 'verify', reason: '验证' }),
    ],
  }))
  assert.equal(out.outcome.kind, 'propose')
  assert.equal(out.outcome.kind === 'propose' ? out.outcome.suggestionId : '', 's2')
  assert.equal(out.lapse, undefined)
  const twoAccepted = landRecommendation(input({
    suggestions: [
      suggestion('late', 3, 'accepted', { action: 'next_member', combo_ref: B, mode: 'verify', reason: '后' }),
      suggestion('early', 1, 'accepted', { action: 'next_member', combo_ref: A, mode: 'implement', reason: '前' }),
    ],
  }))
  assert.equal(twoAccepted.outcome.kind === 'propose' ? twoAccepted.outcome.suggestionId : '', 'late', '按 callSeq 取最后一次，不看记录顺序')
})

test('failed / cancelled 不落推荐（建议只留记录）；并行组交给仲裁', () => {
  for (const state of ['failed', 'cancelled'] as const) {
    assert.deepEqual(landRecommendation(input({ dispatch: { ...input().dispatch, state }, suggestions: [suggestion('s', 1, 'accepted', { action: 'done', reason: 'r' })] })).outcome, { kind: 'none' })
  }
  assert.deepEqual(landRecommendation(input({ dispatch: { ...input().dispatch, inParallelGroup: true } })).outcome, { kind: 'group' })
})

test('done → nothing_next；没有任何建议 → no_suggestion', () => {
  assert.deepEqual(landRecommendation(input({ suggestions: [suggestion('s', 1, 'accepted', { action: 'done', reason: 'r' })] })).outcome, { kind: 'nothing_next' })
  assert.deepEqual(landRecommendation(input()).outcome, { kind: 'no_suggestion' })
})

test('pause_until_quota 通过 → 推荐带 not_before（真实重置时间）', () => {
  const out = landRecommendation(input({
    facts: facts([{ label: '5h', usedPercent: 100, resetsAt: RESET }]),
    suggestions: [suggestion('s', 1, 'accepted', { action: 'pause_until_quota', combo_ref: B, mode: 'implement', reason: '额度用完' })],
  }))
  assert.ok(out.outcome.kind === 'propose')
  assert.equal(out.outcome.notBefore, RESET)
})

test('DOC-064：结束时重新校验不通过 → 先落 lapsed（带规则码）再按无建议处理；额度原因则触发协调', () => {
  const quotaGone = landRecommendation(input({
    facts: facts([{ label: '5h', usedPercent: 100, resetsAt: RESET }]),
    suggestions: [suggestion('s', 1, 'accepted', { action: 'next_member', combo_ref: B, mode: 'verify', reason: 'r' })],
  }))
  assert.deepEqual([quotaGone.lapse?.suggestionId, quotaGone.lapse?.codes, quotaGone.lapse?.reasons.map(r => r.code)], ['s', ['quota_exhausted'], ['quota_exhausted']])
  assert.deepEqual(quotaGone.outcome, { kind: 'quota_replan' }, 'lapsed 与 rejected 同等看待：每条都带额度不可用码 → ④')

  const offline = { ...facts(), combos: facts().combos.map(c => (c.comboRef === B ? { ...c, available: false } : c)) }
  const out = landRecommendation(input({ facts: offline, suggestions: [suggestion('s', 1, 'accepted', { action: 'next_member', combo_ref: B, mode: 'implement', reason: 'r' })] }))
  assert.deepEqual([out.lapse?.suggestionId, out.lapse?.codes], ['s', ['combo_unavailable']]); assert.ok(out.lapse?.reasons[0]?.text)
  assert.deepEqual(out.outcome, { kind: 'no_suggestion' })
})

test('已 lapsed 的建议不再重新校验（补发扫描时额度恢复也不会把它判活）', () => {
  const out = landRecommendation(input({ suggestions: [suggestion('s', 1, 'lapsed', { action: 'next_member', combo_ref: B, mode: 'verify', reason: 'r' }, ['combo_unavailable'])] }))
  assert.equal(out.lapse, undefined)
  assert.deepEqual(out.outcome, { kind: 'no_suggestion' })
})

test('情形 ④ 只在「每一条」被拒建议都带额度不可用码时触发；quota_not_exhausted 不算', () => {
  const allQuota = [suggestion('r1', 1, 'rejected', { action: 'next_member', combo_ref: B, mode: 'verify', reason: 'r' }, ['quota_exhausted']),
    suggestion('r2', 2, 'rejected', { action: 'pause_until_quota', combo_ref: A, mode: 'verify', reason: 'r' }, ['quota_unreadable', 'mode_unknown'])]
  assert.deepEqual(landRecommendation(input({ suggestions: allQuota })).outcome, { kind: 'quota_replan' })
  const mixed = [...allQuota, suggestion('r3', 3, 'rejected', { action: 'next_member', combo_ref: 'x', mode: 'verify', reason: 'r' }, ['combo_unknown'])]
  assert.deepEqual(landRecommendation(input({ suggestions: mixed })).outcome, { kind: 'no_suggestion' })
  const notExhausted = [suggestion('r', 1, 'rejected', { action: 'pause_until_quota', combo_ref: B, mode: 'verify', reason: 'r' }, ['quota_not_exhausted'])]
  assert.deepEqual(landRecommendation(input({ suggestions: notExhausted })).outcome, { kind: 'no_suggestion' })
})

test('先取建议后看可用性：没有任何建议记录且 handoff 不可用 → 注明原因；有建议记录时不看可用性', () => {
  assert.deepEqual(landRecommendation(input({ hostToolsAvailable: undefined, hostToolsUnavailableReason: 'session_predates' })).outcome, { kind: 'no_suggestion', unavailable: 'session_predates' })
  assert.deepEqual(landRecommendation(input({ hostToolsAvailable: [], hostToolsUnavailableReason: 'cli_rejected' })).outcome, { kind: 'no_suggestion', unavailable: 'cli_rejected' })
  const withRecord = landRecommendation(input({ hostToolsAvailable: undefined, hostToolsUnavailableReason: 'session_predates', suggestions: [suggestion('s', 1, 'accepted', { action: 'done', reason: 'r' })] }))
  assert.deepEqual(withRecord.outcome, { kind: 'nothing_next' }, '有建议记录就按建议处理')
  const rejectedOnly = landRecommendation(input({ hostToolsAvailable: undefined, hostToolsUnavailableReason: 'session_predates', suggestions: [suggestion('r', 1, 'rejected', { action: 'next_member', combo_ref: 'x', mode: 'verify', reason: 'r' }, ['combo_unknown'])] }))
  assert.deepEqual(rejectedOnly.outcome, { kind: 'no_suggestion' }, '有被拒的建议记录 → 不注明「早于 handoff」（它明明调用过）')
})
