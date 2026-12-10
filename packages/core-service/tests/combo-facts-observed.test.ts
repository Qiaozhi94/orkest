/**
 * F014 T009（design §5「失败重置时刻进入组合事实」）——组合事实的唯一出口 `#combosOf` 叠加观测窗口，因此可用性校验、handoff 受理、
 * 协作元信息与排期到点检查都看到同一份额度事实。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { freezeCombo } from '@qiaozhi/orkest-contracts'
import type { AdapterRuntimeInfo, ExecutorListing, RuntimeInfo } from '@qiaozhi/orkest-contracts'
import { OBSERVED_WINDOW_LABEL, observedLimitsOf, type Dispatch, type ObservedLimit } from '@qiaozhi/orkest-core-domain'

import { ComboFactsSource } from '../src/combo-facts.ts'
import { snapshotOf } from '../src/send.ts'

const RESET = Date.parse('2026-10-31T14:20:00.000Z')
const FAILED_AT = Date.parse('2026-10-31T09:59:00.000Z')

function sourceWith(adapter: AdapterRuntimeInfo, limits: readonly ObservedLimit[]): ComboFactsSource {
  const listing: ExecutorListing = { descriptor: { id: adapter.executorId } as ExecutorListing['descriptor'], capabilities: { bits: { rate_limits: adapter.rateLimits !== undefined } } } as unknown as ExecutorListing
  return new ComboFactsSource({
    executors: { list: async () => [listing] },
    runtimes: { local: async (): Promise<RuntimeInfo> => ({ runtimeId: 'local', hostname: 'h', kind: 'local', state: 'online', observedAt: 1, adapters: [adapter] }) },
    displayNames: new Map(), displayNameOf: id => id,
    observedLimits: () => limits,
  })
}

const claude = (extra: Partial<AdapterRuntimeInfo> = {}): AdapterRuntimeInfo => ({ executorId: 'claude-code', runtimeId: 'local', state: 'online', availableModels: ['opus'], observedAt: FAILED_AT + 5_000, ...extra })

test('额度不可读的组合：叠加观测窗口后可读且打满', async () => {
  const facts = await sourceWith(claude(), [{ dispatchId: 'd', executorId: 'claude-code', comboRef: 'claude-code/opus', resetsAt: RESET, scope: 'account', failedAt: FAILED_AT }]).facts()
  assert.equal(facts.length, 1)
  assert.equal(facts[0]?.rateLimits, true)
  assert.deepEqual(facts[0]?.windows, [{ label: OBSERVED_WINDOW_LABEL, usedPercent: 100, resetsAt: RESET }])
})

test('实时额度比失败更新 → 不叠加', async () => {
  const live = [{ label: '5H', usedPercent: 10, resetsAt: RESET }]
  const facts = await sourceWith(claude({ rateLimits: live, rateLimitsObservedAt: FAILED_AT + 1 }), [{ dispatchId: 'd', executorId: 'claude-code', comboRef: 'claude-code/opus', resetsAt: RESET, scope: 'account', failedAt: FAILED_AT }]).facts()
  assert.deepEqual(facts[0]?.windows, live)
})

test('没有观测时组合事实原样（不注入依赖也一样）', async () => {
  const facts = await sourceWith(claude(), []).facts()
  assert.equal(facts[0]?.rateLimits, false)
  assert.equal(facts[0]?.windows, undefined)
})

test('F014 回归：观测窗口按真实派工的组合快照（snapshotOf 写下的 executor_id / combo_ref）取数，不是夹具的驼峰键', async () => {
  const combo = freezeCombo({ executorId: 'claude-code', model: 'opus' }, { adapter: 'Claude Code' })
  const d = { dispatch_id: 'd', room_id: 'r', origin: 'user', target_participant_id: 'p', combo_snapshot: snapshotOf(combo), instruction: 'x', context_sources: [], adoption: 'pending', state: 'failed', idempotency_key: 'd', created_at: new Date(FAILED_AT).toISOString(), settled_at: new Date(FAILED_AT).toISOString(), failure_code: 'rate_limited', failure_resets_at: RESET, failure_limit_scope: 'account' } as unknown as Dispatch
  const limits = observedLimitsOf([d], FAILED_AT + 1)
  assert.equal(limits.length, 1, '真实快照必须被认出来')
  assert.equal(limits[0]?.executorId, 'claude-code')
  assert.equal(limits[0]?.comboRef, combo.comboRef)
})
