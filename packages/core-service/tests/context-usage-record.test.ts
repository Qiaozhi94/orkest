/**
 * F014 T016（spec FR-016 / DR-005）——轮次结束带的上下文占用落到该执行的 ExecutionRef（`context_used` / `context_window`），
 * 成员卡的「会话较长」提示据它判断；不带时不写（不估算）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { at, dispatchHarness } from './support/dispatch-harness.ts'

test('turn_completed 带 context → ExecutionRef 写 context_used / context_window', async () => {
  const h = await dispatchHarness()
  try {
    const { executionId, sessionId } = await h.dispatched()
    await h.emit(sessionId, { kind: 'turn_completed', context: { used: 180_000, window: 200_000 }, ...at(1) })
    const e = h.f.store.get('executions', executionId)!
    assert.deepEqual([e.observed_state, e.context_used, e.context_window], ['completed', 180_000, 200_000])
  } finally { await h.f.close() }
})

test('不带 context → 不写', async () => {
  const h = await dispatchHarness()
  try {
    const { executionId, sessionId } = await h.dispatched()
    await h.emit(sessionId, { kind: 'turn_completed', ...at(1) })
    const e = h.f.store.get('executions', executionId)!
    assert.equal(e.context_used, undefined)
    assert.equal(e.context_window, undefined)
  } finally { await h.f.close() }
})
