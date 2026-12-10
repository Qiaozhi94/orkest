/**
 * CODE-010 — staleness 接到运行时（design §5、system-design §3.5「必须实现，否则会留下幽灵状态」）：
 * 定时扫描非终态执行，`now - last_observed_at > 60 秒` 且 F002 `sessionAlive` 报不可达 → `unknown`（不是 failed，
 * Dispatch 保持 submitted）；打开 Room 时对它的执行按需探测一次。已终结 Dispatch 的执行（如放弃后的 unknown）不参与。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { ObservedState } from '@qiaozhi/orkest-core-domain'

import { CLAUDE, dispatchHarness } from './support/dispatch-harness.ts'

type H = Awaited<ReturnType<typeof dispatchHarness>>

async function age(h: H, executionId: string, observed: ObservedState, agoMs: number): Promise<void> {
  const e = h.f.store.get('executions', executionId)!
  await h.f.store.put('executions', { ...e, observed_state: observed, last_observed_at: new Date(Date.parse(h.f.now()) - agoMs).toISOString() })
}

test('超过 60 秒没有观测且会话不可达 → unknown，Dispatch 保持 submitted', async () => {
  const h = await dispatchHarness()
  try {
    const { executionId, dispatchId, sessionId } = await h.dispatched()
    await age(h, executionId, 'running', 120_000)
    h.executors.setAlive(sessionId, false)
    await h.dispatch.scanStaleness()
    assert.equal(h.f.store.get('executions', executionId)?.observed_state, 'unknown')
    assert.equal(h.f.store.get('dispatches', dispatchId)?.state, 'submitted')
  } finally { await h.f.close() }
})

test('会话可达，或还没到阈值：不动（安静的长轮次不是幽灵）', async () => {
  const h = await dispatchHarness()
  try {
    const a = await h.dispatched('m-1', '@codex a')
    await age(h, a.executionId, 'running', 120_000)
    h.executors.setAlive(a.sessionId, true)
    const b = await h.dispatched('m-2', '@claude b', [CLAUDE.comboRef])
    await age(h, b.executionId, 'waiting_approval', 30_000)
    h.executors.setAlive(b.sessionId, false)
    await h.dispatch.scanStaleness()
    assert.equal(h.f.store.get('executions', a.executionId)?.observed_state, 'running')
    assert.equal(h.f.store.get('executions', b.executionId)?.observed_state, 'waiting_approval')
  } finally { await h.f.close() }
})

test('定时器驱动：扫描按间隔自动运行（不靠手动调用）', async () => {
  const h = await dispatchHarness()
  try {
    const { executionId, sessionId } = await h.dispatched()
    await age(h, executionId, 'running', 120_000)
    h.executors.setAlive(sessionId, false)
    h.dispatch.startStalenessScan()
    assert.ok(h.timers.size > 0, '已安排扫描定时器')
    h.timers.fireAll()
    await new Promise(r => setTimeout(r, 20))
    await h.dispatch.idle()
    assert.equal(h.f.store.get('executions', executionId)?.observed_state, 'unknown')
  } finally { await h.f.close() }
})

test('打开 Room 时按需探测：只探这个 Room 的执行', async () => {
  const h = await dispatchHarness()
  try {
    const { executionId, sessionId } = await h.dispatched()
    await age(h, executionId, 'running', 120_000)
    h.executors.setAlive(sessionId, false)
    await h.dispatch.probeRoom('no-such-room')
    assert.equal(h.f.store.get('executions', executionId)?.observed_state, 'running')
    await h.dispatch.probeRoom(h.room.room_id)
    assert.equal(h.f.store.get('executions', executionId)?.observed_state, 'unknown')
  } finally { await h.f.close() }
})
