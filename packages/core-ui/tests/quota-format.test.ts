/**
 * F014 T024（spec FR-006 / AC-005）：额度五种形态 + 观测窗口同一格式；推荐卡依据区经 `quotaOf`；不可读从不显示 0%。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { ComboOption, Dispatch, ExecutorStatus } from '@qiaozhi/orkest-core-service/types'

import { quotaOf, withComboObserved, failureResetCopyOf } from '../src/client/copy.ts'
import { recommendationCardOf } from '../src/client/views/task/recommendation-model.ts'

const base: ExecutorStatus = { executorId: 'claude-code', displayName: 'Claude Code', online: true, capabilities: {}, capabilityReasons: {} }
const AT = Date.parse('2026-11-02T14:20:00')
const NOW = Date.parse('2026-11-02T10:00:00')

test('两窗口 / 一窗口：逐段', () => {
  const two = quotaOf({ ...base, rateLimits: [{ label: 'five_hour', usedPercent: 20, resetsAt: AT }, { label: 'seven_day', usedPercent: 40, resetsAt: AT }] }, NOW)
  assert.equal(two.state, 'readable')
  assert.match(two.text, /^5H:20%\(.+\) 7D:40%\(.+\)$/u)
  assert.equal(quotaOf({ ...base, rateLimits: [{ label: '5h', usedPercent: 3 }] }, NOW).text, '5H:3%')
})

test('∞：可读但没有窗口', () => {
  assert.equal(quotaOf({ ...base, rateLimits: [] }, NOW).text, '∞')
})

test('不足：打满的窗口标 full、整体 exhausted', () => {
  const q = quotaOf({ ...base, rateLimits: [{ label: '5h', usedPercent: 100, resetsAt: AT }, { label: '7d', usedPercent: 40 }] }, NOW)
  assert.equal(q.state === 'readable' && q.exhausted, true)
  assert.deepEqual(q.state === 'readable' ? q.segments.map(s => s.full) : [], [true, false])
})

test('不可读：「—」、原因只进提示、从不显示 0%', () => {
  const q = quotaOf({ ...base, rateLimitsNote: '登录凭据已过期，打开 Claude Code 一次即可刷新' }, NOW)
  assert.equal(q.text, '—')
  assert.equal(q.title, '额度读不出：登录凭据已过期，打开 Claude Code 一次即可刷新')
  assert.doesNotMatch(q.text, /0%/u)
})

test('观测窗口用同一格式：观测:100%(时刻)、算打满', () => {
  const q = quotaOf({ ...base, rateLimits: [{ label: '观测', usedPercent: 100, resetsAt: AT }] }, NOW)
  assert.match(q.text, /^观测:100%\(.+\)$/u)
  assert.equal(q.state === 'readable' && q.exhausted, true)
  assert.equal(q.title, '本次派工撞到额度上限时 CLI 报告的恢复时刻')
})

test('只影响单个组合：所选组合的额度并进观测窗口；其余组合不受影响', () => {
  const live = { ...base, rateLimits: [{ label: '5h', usedPercent: 20 }] }
  assert.match(quotaOf(withComboObserved(live, { observedResetsAt: AT }), NOW).text, /^5H:20% 观测:100%\(.+\)$/u)
  assert.equal(quotaOf(withComboObserved(live, {}), NOW).text, '5H:20%')
})

test('推荐卡依据区：候选带 quotaOf 同格式的额度；执行器读不到时只有名字', () => {
  const combos: ComboOption[] = [{ comboRef: 'claude-code//opus', comboLabel: 'Claude · opus', executorId: 'claude-code', model: 'opus' }, { comboRef: 'x//m', comboLabel: 'X · m', executorId: 'x', model: 'm' }]
  const d = { dispatch_id: 'd', room_id: 'r', origin: 'member_recommended', target_participant_id: 'p', combo_snapshot: {}, instruction: 'i', context_sources: [], adoption: 'pending', state: 'proposed', idempotency_key: 'k', created_at: 'x', recommendation: { source: 'member', action: 'next_member', rule: 'r', reason: 'r', candidates: ['claude-code//opus', 'x//m'] } } as unknown as Dispatch
  const executors = [{ ...base, rateLimits: [{ label: '5h', usedPercent: 3 }] }]
  const card = recommendationCardOf(d, { dispatches: [], coordinatorCalls: [] }, combos, executors)
  assert.deepEqual(card.candidates, [`Claude · opus（额度 ${quotaOf(executors[0], Date.now()).text}）`, 'X · m'])
  assert.deepEqual(recommendationCardOf(d, { dispatches: [], coordinatorCalls: [] }, combos).candidates, ['Claude · opus', 'X · m'], '没传执行器照旧')
})

test('FR-008：失败行的重置时刻——同日只写时分、跨日带日期、没有就不写（不估算）', () => {
  const now = new Date(2026, 10, 2, 9, 0).getTime()
  assert.equal(failureResetCopyOf(new Date(2026, 10, 2, 13, 5).getTime(), now), 'CLI 报告的重置时刻：13:05')
  assert.equal(failureResetCopyOf(new Date(2026, 10, 3, 1, 30).getTime(), now), 'CLI 报告的重置时刻：11/3 01:30')
  assert.equal(failureResetCopyOf(undefined, now), undefined)
})

test('BUG-20261217002：带分组前缀（ · ）的窗口名保留分组名', () => {
  const q = quotaOf({
    ...base,
    rateLimits: [
      { label: 'Gemini · 5h', usedPercent: 14, resetsAt: AT },
      { label: 'Gemini · weekly(7d)', usedPercent: 16 },
      { label: 'Claude/GPT · 5h', usedPercent: 0 },
      { label: 'Claude/GPT · weekly(7d)', usedPercent: 3 },
    ],
  }, NOW)
  assert.equal(q.state, 'readable')
  assert.match(q.text, /^Gemini 5H:14%\(.+\) Gemini 7D:16% Claude\/GPT 5H:0% Claude\/GPT 7D:3%$/u)
})
