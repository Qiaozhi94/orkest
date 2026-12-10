/**
 * F015-CODE-008：`endUndelivered` 的两个快照分支（静默失效 #31）——交付结果不明交给执行终态出口并标 late（可能已执行，要补拍），
 * 其余未交付结束交给 notDelivered（没交给执行器，不拍后快照）。重启时快照行对账另有兜底，所以这里在出口处直接锁住。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { executionIdOf } from '@qiaozhi/orkest-core-domain'

import type { WorkspaceSnapshotsPort } from '../src/deps.ts'
import { endUndelivered } from '../src/undelivered.ts'
import { coreFixture } from './support/core.ts'

function recordingPort(): WorkspaceSnapshotsPort & { calls: string[] } {
  const calls: string[] = []
  return {
    calls,
    before: async () => {}, markHandoff: () => {}, reconcile: async () => {}, idle: async () => {}, close: () => {},
    notDelivered: d => { calls.push(`notDelivered:${d.dispatch_id}`) },
    onExecutionTerminal: (e, o) => { calls.push(`terminal:${e.execution_id}:${o?.late === true ? 'late' : 'live'}`) },
  }
}

const pending = (id: string) => ({
  dispatch_id: id, room_id: 'r', origin: 'user', target_participant_id: 'p', combo_snapshot: {}, instruction: 'i', context_sources: [], adoption: 'pending',
  state: 'pending_start', idempotency_key: id, created_at: '2026-10-09T00:00:00.000Z',
}) as never

test('交付结果不明 → onExecutionTerminal(late)；启动中断 / 撤销 / 同步拒绝 → notDelivered', async () => {
  const f = await coreFixture()
  try {
    const port = recordingPort()
    const deps = { ...f, workspaceSnapshots: port }
    await endUndelivered(deps, pending('d1'), { type: 'delivery_unknown' })
    await endUndelivered(deps, pending('d2'), { type: 'start_interrupted' })
    await endUndelivered(deps, pending('d3'), { type: 'cancel' })
    await endUndelivered(deps, pending('d4'), { type: 'start_rejected', code: 'not_signed_in' })
    assert.deepEqual(port.calls, [`terminal:${executionIdOf('d1')}:late`, 'notDelivered:d2', 'notDelivered:d3', 'notDelivered:d4'])
  } finally { await f.close() }
})
