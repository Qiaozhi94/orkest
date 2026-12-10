/**
 * F014 T016（spec FR-016）——Codex `thread/tokenUsage/updated` 的 `modelContextWindow` 与 `last.inputTokens`（spikes/first-response 实录形态）
 * → 本轮 `turn_completed.context`；没有窗口时不带。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { CodexEventMapper } from '../src/mapping.ts'

test('tokenUsage/updated 带 modelContextWindow → turn_completed.context', () => {
  const m = new CodexEventMapper()
  m.notification('thread/tokenUsage/updated', { threadId: 't', turnId: 'u', tokenUsage: { last: { inputTokens: 20479, outputTokens: 6, totalTokens: 20485 }, total: { inputTokens: 20479 }, modelContextWindow: 258400 } })
  const done = m.notification('turn/completed', { threadId: 't', turn: { id: 'u', status: 'completed', items: [] } }).find(e => e.kind === 'turn_completed') as { context?: unknown } | undefined
  assert.deepEqual(done?.context, { used: 20479, window: 258400 })
})

test('没有 modelContextWindow → 不带 context', () => {
  const m = new CodexEventMapper()
  m.notification('thread/tokenUsage/updated', { threadId: 't', turnId: 'u', tokenUsage: { last: { inputTokens: 5 } } })
  const done = m.notification('turn/completed', { threadId: 't', turn: { id: 'u', status: 'completed', items: [] } }).find(e => e.kind === 'turn_completed') as { context?: unknown } | undefined
  assert.equal(done?.context, undefined)
})
