/**
 * T007 — staleness 判定（spec FR-008 / TR-002；design §5「staleness」、DQ-002 阈值 60 秒）。
 *
 * 规则：非终态 ExecutionRef 的 `last_observed_at` 超过阈值 **且** 会话不可达 → 置 `unknown`
 * （不是 `failed`）。只超时不判定：一次长模型停顿不能被当成失联。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { OBSERVED_STATES, STALENESS_THRESHOLD_MS, isStale } from '../src/index.ts'

const T0 = Date.parse('2026-09-23T10:00:00.000Z')
const last = new Date(T0).toISOString()

test('阈值是 60 秒（DQ-002）', () => {
  assert.equal(STALENESS_THRESHOLD_MS, 60_000)
})

test('超时且不可达 → 置 unknown', () => {
  assert.equal(isStale({ observedState: 'running', lastObservedAt: last, nowMs: T0 + 60_001, reachable: false }), true)
})

test('恰好等于阈值不算超时（严格大于）', () => {
  assert.equal(isStale({ observedState: 'running', lastObservedAt: last, nowMs: T0 + 60_000, reachable: false }), false)
})

test('超时但会话可达 → 不置 unknown（长停顿不是失联）', () => {
  assert.equal(isStale({ observedState: 'running', lastObservedAt: last, nowMs: T0 + 600_000, reachable: true }), false)
})

test('未超时即使不可达也不置 unknown', () => {
  assert.equal(isStale({ observedState: 'waiting_approval', lastObservedAt: last, nowMs: T0 + 1_000, reachable: false }), false)
})

test('只作用于 starting / running / waiting_approval / waiting_input（F008 同口径参与陈旧扫描）；终态与已是 unknown 的一律不动', () => {
  const eligible = new Set(['starting', 'running', 'waiting_approval', 'waiting_input'])
  for (const observedState of OBSERVED_STATES) {
    const stale = isStale({ observedState, lastObservedAt: last, nowMs: T0 + 3_600_000, reachable: false })
    assert.equal(stale, eligible.has(observedState), observedState)
  }
})

test('last_observed_at 不可解析（记录损坏）且不可达 → 按超时处理，宁可探测不留幽灵', () => {
  assert.equal(isStale({ observedState: 'running', lastObservedAt: 'garbage', nowMs: T0, reachable: false }), true)
  assert.equal(isStale({ observedState: 'running', lastObservedAt: 'garbage', nowMs: T0, reachable: true }), false)
})

test('阈值可注入（测试 / 调参用），缺省取 STALENESS_THRESHOLD_MS', () => {
  assert.equal(isStale({ observedState: 'running', lastObservedAt: last, nowMs: T0 + 5_001, reachable: false, thresholdMs: 5_000 }), true)
  assert.equal(isStale({ observedState: 'running', lastObservedAt: last, nowMs: T0 + 5_001, reachable: false }), false)
})
