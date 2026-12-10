/**
 * F005 T008 / FR-002 / AC-002 — 建议校验规则表、额度口径与确认时校验（design §5 规则表、「额度判定口径」「确认时的重新校验」、DQ-026）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { QUOTA_UNAVAILABLE_CODES, quotaStatusOf, validateConfirm, validateSuggestion } from '../src/index.ts'
import type { SuggestionFacts } from '../src/index.ts'

const A = 'codex/cli-login/gpt-5-codex/medium'
const B = 'claude-code/cli-login/claude-sonnet-4-5/high'
const C = 'claude-code/cli-login/claude-haiku-4-5/low'
const NOW = 1_790_000_000_000
const RESET = NOW + 3_600_000

function facts(overrides: Partial<SuggestionFacts> = {}): SuggestionFacts {
  return {
    combos: [
      { comboRef: A, available: true, rateLimits: true, windows: [{ label: '5h', usedPercent: 10, resetsAt: RESET }] },
      { comboRef: B, available: true, rateLimits: true, windows: [{ label: '5h', usedPercent: 20, resetsAt: RESET }] },
      { comboRef: C, available: true, rateLimits: false },
    ],
    tiers: new Map([[A, 'strong'], [B, 'standard'], [C, 'economy']]),
    suggesterComboRef: A,
    ...overrides,
  }
}
const codes = (r: ReturnType<typeof validateSuggestion>) => (r.ok ? [] : r.reasons.map(x => x.code))
const withWindows = (ref: string, windows: SuggestionFacts['combos'][number]['windows']) =>
  facts({ combos: facts().combos.map(c => (c.comboRef === ref ? { ...c, windows } : c)) })

test('done 只要求 reason；三种动作都要 combo_ref 与 mode（missing_field）', () => {
  assert.equal(validateSuggestion({ action: 'done', reason: '无' }, facts()).ok, true)
  for (const action of ['next_member', 'pause_until_quota', 'suggest_downgrade'] as const) {
    assert.ok(codes(validateSuggestion({ action, reason: 'r' }, facts())).includes('missing_field'), action)
  }
  assert.ok(codes(validateSuggestion({ action: 'done' } as never, facts())).includes('missing_field'), 'reason 必填')
})

test('mode_unknown / combo_unknown：不在六种模式 / 不在派工目标清单', () => {
  assert.deepEqual(codes(validateSuggestion({ action: 'next_member', combo_ref: B, mode: 'deploy' as never, reason: 'r' }, facts())), ['mode_unknown'])
  assert.deepEqual(codes(validateSuggestion({ action: 'next_member', combo_ref: 'dsh-native/x/y', mode: 'verify', reason: 'r' }, facts())), ['combo_unknown'])
})

test('next_member：combo_unavailable、quota_exhausted；额度够且可用 → 通过', () => {
  assert.equal(validateSuggestion({ action: 'next_member', combo_ref: B, mode: 'verify', reason: 'r' }, facts()).ok, true)
  const offline = facts({ combos: facts().combos.map(c => (c.comboRef === B ? { ...c, available: false } : c)) })
  assert.deepEqual(codes(validateSuggestion({ action: 'next_member', combo_ref: B, mode: 'verify', reason: 'r' }, offline)), ['combo_unavailable'])
  const full = withWindows(B, [{ label: '5h', usedPercent: 100, resetsAt: RESET }])
  assert.deepEqual(codes(validateSuggestion({ action: 'next_member', combo_ref: B, mode: 'verify', reason: 'r' }, full)), ['quota_exhausted'])
})

test('pause_until_quota：quota_unreadable / quota_not_exhausted / no_reset_time；通过时给出 not_before', () => {
  assert.deepEqual(codes(validateSuggestion({ action: 'pause_until_quota', combo_ref: C, mode: 'implement', reason: 'r' }, facts())), ['quota_unreadable'])
  assert.deepEqual(codes(validateSuggestion({ action: 'pause_until_quota', combo_ref: B, mode: 'implement', reason: 'r' }, facts())), ['quota_not_exhausted'])
  const noReset = withWindows(B, [{ label: '5h', usedPercent: 100 }])
  assert.deepEqual(codes(validateSuggestion({ action: 'pause_until_quota', combo_ref: B, mode: 'implement', reason: 'r' }, noReset)), ['no_reset_time'])
  const full = withWindows(B, [{ label: '5h', usedPercent: 100, resetsAt: RESET }])
  const ok = validateSuggestion({ action: 'pause_until_quota', combo_ref: B, mode: 'implement', reason: 'r' }, full)
  assert.ok(ok.ok)
  assert.equal(ok.notBefore, RESET)
})

test('suggest_downgrade：tier_unknown（建议者或目标无档次）、downgrade_not_lower；更低档 → 通过', () => {
  assert.equal(validateSuggestion({ action: 'suggest_downgrade', combo_ref: C, mode: 'implement', reason: 'r' }, facts()).ok, true)
  assert.deepEqual(codes(validateSuggestion({ action: 'suggest_downgrade', combo_ref: A, mode: 'implement', reason: 'r' }, facts({ suggesterComboRef: B }))), ['downgrade_not_lower'])
  assert.deepEqual(codes(validateSuggestion({ action: 'suggest_downgrade', combo_ref: B, mode: 'implement', reason: 'r' }, facts({ suggesterComboRef: B }))), ['downgrade_not_lower'], '同档不是降档')
  assert.deepEqual(codes(validateSuggestion({ action: 'suggest_downgrade', combo_ref: C, mode: 'implement', reason: 'r' }, facts({ tiers: new Map([[A, 'strong']]) }))), ['tier_unknown'])
  const noParent = facts()
  delete (noParent as { suggesterComboRef?: string }).suggesterComboRef
  assert.deepEqual(codes(validateSuggestion({ action: 'suggest_downgrade', combo_ref: C, mode: 'implement', reason: 'r' }, noParent)), ['tier_unknown'], '没有比较基准（DOC-067）')
})

test('verify_single_combo：只有一个可用组合时不做验证推荐', () => {
  const single = facts({ combos: [{ comboRef: A, available: true, rateLimits: false }] })
  assert.deepEqual(codes(validateSuggestion({ action: 'next_member', combo_ref: A, mode: 'verify', reason: 'r' }, single)), ['verify_single_combo'])
  assert.equal(validateSuggestion({ action: 'next_member', combo_ref: A, mode: 'implement', reason: 'r' }, single).ok, true)
})

test('收集全部不通过项；回给模型的文本只含原因与清单，不含其它成员内容（NFR-003）', () => {
  const r = validateSuggestion({ action: 'next_member', combo_ref: 'nope', mode: 'deploy' as never, reason: 'r' }, facts())
  assert.ok(!r.ok)
  assert.deepEqual(r.reasons.map(x => x.code), ['mode_unknown', 'combo_unknown'])
  assert.match(r.text, /^校验未通过：/u)
  assert.ok(r.text.includes(A) && r.text.includes(B) && r.text.includes('verify'), '附可选组合与模式清单')
})

test('policy_denied：v0.1 没有贡献点，恒为通过（DOC-076）', () => {
  assert.equal(validateSuggestion({ action: 'next_member', combo_ref: B, mode: 'verify', reason: 'r' }, facts()).ok, true)
})

test('额度不可用规则码 = { quota_exhausted, quota_unreadable, no_reset_time }，quota_not_exhausted 不在其中', () => {
  assert.deepEqual([...QUOTA_UNAVAILABLE_CODES].sort(), ['no_reset_time', 'quota_exhausted', 'quota_unreadable'])
})

test('额度口径（DOC-077）：任一窗口 ≥100% 为不足；重置时间取不足窗口 resetsAt 的最大值；不足窗口缺 resetsAt → 无重置时间', () => {
  assert.deepEqual(quotaStatusOf(false, [{ label: '5h', usedPercent: 100, resetsAt: RESET }]), { state: 'unreadable' })
  assert.deepEqual(quotaStatusOf(true, [{ label: '5h' }]), { state: 'unreadable' }, '没有任何带 usedPercent 的窗口')
  assert.deepEqual(quotaStatusOf(true, [{ label: '5h', usedPercent: 99 }, { label: 'week', usedPercent: 50 }]), { state: 'ok' })
  assert.deepEqual(quotaStatusOf(true, [{ label: '5h', usedPercent: 100, resetsAt: RESET }, { label: 'week', usedPercent: 40, resetsAt: RESET + 9 }]), { state: 'exhausted', resetsAt: RESET }, '只满一个')
  assert.deepEqual(quotaStatusOf(true, [{ label: '5h', usedPercent: 100, resetsAt: RESET }, { label: 'week', usedPercent: 100, resetsAt: RESET + 9 }]), { state: 'exhausted', resetsAt: RESET + 9 }, '两窗全满取最大')
  assert.deepEqual(quotaStatusOf(true, [{ label: '5h', usedPercent: 100, resetsAt: RESET }, { label: 'week', usedPercent: 100 }]), { state: 'exhausted' }, '满的那个没有 resetsAt')
})

test('确认时校验（DOC-065）：按 next_member 规则；到点且恢复的排期推荐通过，未到点 → not_yet_due；member_left', () => {
  assert.deepEqual(validateConfirm({ comboRef: B, mode: 'implement', notBefore: RESET }, facts(), { now: RESET + 1 }), { ok: true })
  assert.deepEqual(validateConfirm({ comboRef: B, mode: 'implement', notBefore: RESET }, facts(), { now: RESET - 1 }), { ok: false, rule: 'not_yet_due' })
  const full = withWindows(B, [{ label: '5h', usedPercent: 100, resetsAt: RESET }])
  assert.deepEqual(validateConfirm({ comboRef: B, mode: 'implement' }, full, { now: NOW }), { ok: false, rule: 'quota_exhausted' })
  assert.deepEqual(validateConfirm({ comboRef: 'gone', mode: 'implement' }, facts(), { now: NOW }), { ok: false, rule: 'combo_unknown' })
  assert.deepEqual(validateConfirm({ comboRef: B, mode: 'implement' }, facts(), { now: NOW, memberLeft: true }), { ok: false, rule: 'member_left' })
  assert.deepEqual(validateConfirm({ comboRef: C, mode: 'implement' }, facts(), { now: NOW }), { ok: true }, '额度读不出不拦确认（只有排期才要求可读）')
})

test('F005-CODE-022：确认时校验的三个反例——组合不可用 / 模式无法识别 / 只剩一个可用组合时的验证', () => {
  const offline = facts({ combos: facts().combos.map(c => (c.comboRef === B ? { ...c, available: false } : c)) })
  assert.deepEqual(validateConfirm({ comboRef: B, mode: 'implement' }, offline, { now: NOW }), { ok: false, rule: 'combo_unavailable' })
  assert.deepEqual(validateConfirm({ comboRef: B, mode: 'deploy' as never }, facts(), { now: NOW }), { ok: false, rule: 'mode_unknown' })
  const single = facts({ combos: facts().combos.map(c => (c.comboRef === B ? c : { ...c, available: false })) })
  assert.deepEqual(validateConfirm({ comboRef: B, mode: 'verify' }, single, { now: NOW }), { ok: false, rule: 'verify_single_combo' })
  assert.deepEqual(validateConfirm({ comboRef: B, mode: 'implement' }, single, { now: NOW }), { ok: true }, '只剩一个组合时非验证模式照常可确认')
})
