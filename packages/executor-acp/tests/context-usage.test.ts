/**
 * F014 T016（spec FR-016；design §5「工具观测与上下文占用」）——ACP `usage_update`（`used` / `size`，OpenCode 实录形态）记下最近一次，
 * 本轮正常结束时随 `turn_completed` 带出 `context`；没收到过就不带；`usage_update` 本身照旧进 raw。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { openRunning } from './support/harness.ts'

test('usage_update → 本轮 turn_completed 带 context（取最近一次）', async () => {
  const h = await openRunning()
  h.proc.update({ sessionUpdate: 'usage_update', used: 46177, size: 1000000, cost: { amount: 0.007, currency: 'USD' } })
  h.proc.update({ sessionUpdate: 'usage_update', used: 46215, size: 1000000 })
  h.proc.respond('session/prompt', { stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 2, totalTokens: 12 } })
  const done = await h.until(e => e.kind === 'turn_completed')
  assert.deepEqual((done as { context?: unknown }).context, { used: 46215, window: 1000000 })
  assert.ok(h.events.some(e => e.kind === 'raw' && (e as { sourceType?: string }).sourceType === 'usage_update'), 'usage_update 照旧进 raw')
})

test('没收到 usage_update / 形状不对 → 不带 context', async () => {
  const h = await openRunning()
  h.proc.update({ sessionUpdate: 'usage_update', used: 'x', size: 0 })
  h.proc.respond('session/prompt', { stopReason: 'end_turn' })
  const done = await h.until(e => e.kind === 'turn_completed')
  assert.equal((done as { context?: unknown }).context, undefined)
})
