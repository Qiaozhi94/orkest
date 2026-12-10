/**
 * T104 [TEST] · 旅程 J4：在一个列表里看到所有工作的当前状态（spec US-004.1–.2；AC-009 / AC-018）。
 * 浏览器侧（平铺呈现、点击直达）由 T023 的 e2e 承担。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { createJourneyHarness } from './harness.ts'

const at = { at: 1_790_000_000_000, elapsedMs: 0 }

test('J4.1 / J4.2 四种状态平铺、按最近活动排序；需要介入的行指向触发它的 Dispatch', async () => {
  const h = await createJourneyHarness()
  try {
    h.executor.setCapabilities('codex', { approvals: true, approvals_active: true })
    const mk = async (goal: string, i: number) => {
      const { room } = await h.tasks.createTask({ goal, idempotencyKey: `t-${i}` })
      const sent = await h.dispatch.send({ roomId: room.room_id, clientMessageId: `m-${i}`, body: '@codex 干活', mentions: [{ comboRef: 'codex/cli-login/gpt-5-codex/medium' }] })
      assert.ok(sent.ok)
      return { room, dispatchId: sent.dispatches[0]!.dispatch_id }
    }
    const done = await mk('已完成的任务', 1)
    const failing = await mk('会失败的任务', 2)
    const waiting = await mk('等权限的任务', 3)
    const runningT = await mk('执行中的任务', 4)
    await h.elapseStartWindow()
    const sessionOf = (id: string) => h.projection.executionsOf(id)[0]!.executor_session_id
    await h.executor.emit(sessionOf(done.dispatchId), { kind: 'turn_completed', ...at })
    await h.executor.emit(sessionOf(failing.dispatchId), { kind: 'error', code: 'rate_limited', message: '额度耗尽', ...at })
    await h.executor.emit(sessionOf(waiting.dispatchId), { kind: 'approval_request', requestId: '1', approvalKind: 'command_execution', detail: {}, ...at })
    await h.executor.emit(sessionOf(runningT.dispatchId), { kind: 'text', delta: '…', ...at })

    const rows = h.projection.taskList()
    const byTitle = new Map(rows.map(r => [r.title, r]))
    assert.equal(byTitle.get('已完成的任务')?.status, 'completed')
    assert.equal(byTitle.get('会失败的任务')?.status, 'failed')
    assert.equal(byTitle.get('等权限的任务')?.status, 'waiting_approval')
    assert.equal(byTitle.get('执行中的任务')?.status, 'running')
    assert.equal(byTitle.get('等权限的任务')?.attentionDispatchId, waiting.dispatchId)
    assert.equal(byTitle.get('会失败的任务')?.needsAttention, true)
    assert.equal(byTitle.get('执行中的任务')?.needsAttention, false)
    const times = rows.map(r => r.lastActivityAt)
    assert.deepEqual(times, [...times].sort().reverse(), '按最近活动倒序平铺，不按状态分组')
  } finally { await h.close() }
})
