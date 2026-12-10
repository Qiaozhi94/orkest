/**
 * F014 T009（spec FR-008；design §5「失败重置时刻进入组合事实（观测窗口）」；ADR-0011 修订记录 2026-10-31）。
 *
 * 锁：
 * - 只取「额度失败、重置时刻还没到」的派工；范围按 `failure_limit_scope`（缺省 = 只关乎失败的那个组合）；
 * - 叠加条件：实时额度不可读，或实时读数的读取时刻早于这次失败；实时读数更新时一律不叠加（实时优先）；
 * - 叠加后该组合视为可读，`quotaStatusOf` 得到打满 + 重置时刻，`validateSuggestion` 据此给出 `pause_until_quota` 的 `notBefore`；
 * - 多条观测取最晚的时刻；到点后观测消失，实时仍不可读即「读不出」（不估算）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { Dispatch } from '../src/index.ts'
import { OBSERVED_WINDOW_LABEL, notBeforeTransition, observedLimitsOf, overlayObservedQuota, quotaStatusOf } from '../src/index.ts'

const NOW = Date.parse('2026-10-31T10:00:00.000Z')
const RESET = Date.parse('2026-10-31T14:20:00.000Z')
const FAILED_AT = '2026-10-31T09:59:00.000Z'

function failed(id: string, executorId: string, comboRef: string, extra: Partial<Dispatch> = {}): Dispatch {
  return {
    dispatch_id: id, room_id: 'rom_1', origin: 'user', target_participant_id: 'par_1', combo_snapshot: { executor_id: executorId, combo_ref: comboRef },
    instruction: 'x', context_sources: [], adoption: 'pending', state: 'failed', idempotency_key: id, created_at: FAILED_AT,
    settled_at: FAILED_AT, failure_code: 'rate_limited', failure_resets_at: RESET, ...extra,
  }
}

test('observedLimitsOf：只取额度失败且重置时刻未到的派工；范围缺省为组合级', () => {
  const limits = observedLimitsOf([
    failed('d_combo', 'claude-code', 'claude-code/opus'),
    failed('d_account', 'codex', 'codex/gpt', { failure_limit_scope: 'account' }),
    failed('d_past', 'claude-code', 'claude-code/opus', { failure_resets_at: NOW - 1 }),
    failed('d_no_time', 'claude-code', 'claude-code/opus', { failure_resets_at: undefined }),
    failed('d_other', 'claude-code', 'claude-code/opus', { failure_code: 'protocol' }),
  ], NOW)
  assert.deepEqual(limits, [
    { dispatchId: 'd_combo', executorId: 'claude-code', comboRef: 'claude-code/opus', resetsAt: RESET, scope: 'combo', failedAt: Date.parse(FAILED_AT) },
    { dispatchId: 'd_account', executorId: 'codex', comboRef: 'codex/gpt', resetsAt: RESET, scope: 'account', failedAt: Date.parse(FAILED_AT) },
  ])
})

const LIMIT = { dispatchId: 'd', executorId: 'claude-code', comboRef: 'claude-code/opus', resetsAt: RESET, scope: 'combo' as const, failedAt: Date.parse(FAILED_AT) }

test('实时额度不可读 → 叠加观测窗口，组合视为可读，打满且带重置时刻', () => {
  const out = overlayObservedQuota({ executorId: 'claude-code', comboRef: 'claude-code/opus', rateLimits: false }, undefined, [LIMIT])
  assert.equal(out.rateLimits, true)
  assert.deepEqual(out.windows, [{ label: OBSERVED_WINDOW_LABEL, usedPercent: 100, resetsAt: RESET }])
  assert.deepEqual(quotaStatusOf(out.rateLimits, out.windows), { state: 'exhausted', resetsAt: RESET })
})

test('实时读数早于失败 → 实时窗口之外再叠加观测窗口；实时读数比失败新 → 不叠加（无论打满与否）', () => {
  const live = [{ label: '5H', usedPercent: 40, resetsAt: RESET - 3_600_000 }]
  const older = overlayObservedQuota({ executorId: 'claude-code', comboRef: 'claude-code/opus', rateLimits: true, windows: live }, Date.parse(FAILED_AT) - 1, [LIMIT])
  assert.deepEqual(older.windows, [...live, { label: OBSERVED_WINDOW_LABEL, usedPercent: 100, resetsAt: RESET }])
  assert.deepEqual(quotaStatusOf(older.rateLimits, older.windows), { state: 'exhausted', resetsAt: RESET })
  const newer = overlayObservedQuota({ executorId: 'claude-code', comboRef: 'claude-code/opus', rateLimits: true, windows: live }, Date.parse(FAILED_AT) + 1, [LIMIT])
  assert.deepEqual(newer, { rateLimits: true, windows: live }, '额度可能已提前恢复：实时优先')
})

test('范围：组合级只影响失败的那个组合；账户级影响该执行器全部组合；别的执行器都不受影响', () => {
  const other = overlayObservedQuota({ executorId: 'claude-code', comboRef: 'claude-code/sonnet', rateLimits: false }, undefined, [LIMIT])
  assert.deepEqual(other, { rateLimits: false }, '组合级不波及同执行器别的组合')
  const account = overlayObservedQuota({ executorId: 'claude-code', comboRef: 'claude-code/sonnet', rateLimits: false }, undefined, [{ ...LIMIT, scope: 'account' }])
  assert.equal(account.rateLimits, true)
  const otherExecutor = overlayObservedQuota({ executorId: 'codex', comboRef: 'codex/gpt', rateLimits: false }, undefined, [{ ...LIMIT, scope: 'account' }])
  assert.deepEqual(otherExecutor, { rateLimits: false })
})

test('多条观测取最晚的重置时刻（一个窗口）', () => {
  const out = overlayObservedQuota({ executorId: 'claude-code', comboRef: 'claude-code/opus', rateLimits: false }, undefined, [LIMIT, { ...LIMIT, dispatchId: 'd2', resetsAt: RESET + 60_000 }])
  assert.deepEqual(out.windows, [{ label: OBSERVED_WINDOW_LABEL, usedPercent: 100, resetsAt: RESET + 60_000 }])
})

test('到点：观测已过期不再叠加，实时仍不可读 → 到点判定为读不出（不估算、不自动提交）', () => {
  const atDue = observedLimitsOf([failed('d', 'claude-code', 'claude-code/opus')], RESET)
  assert.deepEqual(atDue, [], '到点即过期')
  const fact = overlayObservedQuota({ executorId: 'claude-code', comboRef: 'claude-code/opus', rateLimits: false }, undefined, atDue)
  assert.deepEqual(notBeforeTransition({ now: RESET, notBefore: RESET, rateLimits: fact.rateLimits, ...(fact.windows === undefined ? {} : { windows: fact.windows }) }), { result: 'unreadable' })
})
