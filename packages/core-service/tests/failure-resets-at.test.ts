/**
 * F014 T009（spec FR-008 / DR-005；design §3、§5「失败重置时刻进入组合事实」）——额度失败的重置时刻与范围随结算落到派工上。
 *
 * 锁：`error(rate_limited)` 带 `resetsAt` / `limitScope` → Dispatch 写 `failure_resets_at` / `failure_limit_scope`（与结算同一次写入）；
 * 不带时不写；非额度失败即便带了也不写（只有额度失败的时刻有意义）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { at, dispatchHarness } from './support/dispatch-harness.ts'

test('额度失败带重置时刻与账户级范围 → 派工随结算写 failure_resets_at / failure_limit_scope', async () => {
  const h = await dispatchHarness()
  try {
    const { dispatchId, sessionId } = await h.dispatched()
    await h.emit(sessionId, { kind: 'error', code: 'rate_limited', message: 'limit', resetsAt: 1_761_917_400_000, limitScope: 'account', ...at(1) })
    const d = h.f.store.get('dispatches', dispatchId)!
    assert.deepEqual([d.state, d.failure_code, d.failure_resets_at, d.failure_limit_scope], ['failed', 'rate_limited', 1_761_917_400_000, 'account'])
  } finally { await h.f.close() }
})

test('只有时刻没有范围 → 范围缺省（只关乎本次组合）', async () => {
  const h = await dispatchHarness()
  try {
    const { dispatchId, sessionId } = await h.dispatched()
    await h.emit(sessionId, { kind: 'error', code: 'rate_limited', message: 'limit', resetsAt: 1_761_917_400_000, ...at(1) })
    const d = h.f.store.get('dispatches', dispatchId)!
    assert.equal(d.failure_resets_at, 1_761_917_400_000)
    assert.equal(d.failure_limit_scope, undefined)
  } finally { await h.f.close() }
})

test('额度失败没带时刻 → 不写；非额度失败带了也不写', async () => {
  const h = await dispatchHarness()
  try {
    const a = await h.dispatched()
    await h.emit(a.sessionId, { kind: 'error', code: 'rate_limited', message: 'limit', ...at(1) })
    assert.equal(h.f.store.get('dispatches', a.dispatchId)?.failure_resets_at, undefined)
  } finally { await h.f.close() }
  const h2 = await dispatchHarness()
  try {
    const b = await h2.dispatched()
    await h2.emit(b.sessionId, { kind: 'error', code: 'protocol', message: 'x', resetsAt: 1, limitScope: 'account', ...at(1) })
    const d = h2.f.store.get('dispatches', b.dispatchId)!
    assert.deepEqual([d.failure_code, d.failure_resets_at, d.failure_limit_scope], ['protocol', undefined, undefined])
  } finally { await h2.f.close() }
})
