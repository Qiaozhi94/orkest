/**
 * T105 [TEST] · 旅程 J5：在 Room 内读完回答并继续推进（spec US-005.1–.2；AC-010 / AC-015）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { createJourneyHarness, openTaskRoom } from './harness.ts'

const CODEX = { comboRef: 'codex/cli-login/gpt-5-codex/medium' }
const at = { at: 1_790_000_000_000, elapsedMs: 0 }
const LONG_ANSWER = Array.from({ length: 6 }, (_, i) => `## 第 ${i + 1} 节\n\n${'安装步骤说明。'.repeat(40)}`).join('\n\n')

test('J5.1 多节长回答经 ExecutionRef 完整读回；Core storage 只有 answer_digest、没有正文', async () => {
  const h = await createJourneyHarness()
  try {
    const { room } = await openTaskRoom(h)
    await h.dispatch.send({ roomId: room.room_id, clientMessageId: 'm-1', body: '@codex 写安装段', mentions: [CODEX] })
    await h.elapseStartWindow()
    const d = h.projection.dispatchesOf(room.room_id)[0]!
    const exec = h.projection.executionsOf(d.dispatch_id)[0]!
    h.executor.writeAnsweredTurn(exec.executor_session_id, exec.execution_id, LONG_ANSWER)
    await h.executor.emit(exec.executor_session_id, { kind: 'turn_completed', ...at })
    // F008 D2 起回答另带 `model` / `sessionModel`（取自落盘日志，本旅程不关心）：剔除这两个字段后其余全等（F008-CODE-015）。
    const answer: Record<string, unknown> = { ...await h.projection.executionAnswer(exec.execution_id) }
    delete answer['model']
    delete answer['sessionModel']
    assert.deepEqual(answer, { kind: 'complete', text: LONG_ANSWER })
    assert.ok(h.projection.executionsOf(d.dispatch_id)[0]?.answer_digest)
    assert.equal((await h.rawStorageDump()).includes('安装步骤说明。安装步骤说明。'), false, '正文不得进 Core storage')
  } finally { await h.close() }
})

test('J5.2 读完后再次 @ 同一成员：续用同一会话、新建 Dispatch', async () => {
  const h = await createJourneyHarness()
  try {
    const { room } = await openTaskRoom(h)
    // F033：缺省行为由行为组合实例推出（实现结算后默认检视、冷启动），续用会话的用例显式钉住「实现」。
    await h.dispatch.send({ roomId: room.room_id, clientMessageId: 'm-1', body: '@codex 写安装段', mentions: [CODEX], mode: 'implement' })
    await h.elapseStartWindow()
    const first = h.projection.dispatchesOf(room.room_id)[0]!
    const exec = h.projection.executionsOf(first.dispatch_id)[0]!
    h.executor.setAlive(exec.executor_session_id, true)
    await h.executor.emit(exec.executor_session_id, { kind: 'turn_completed', ...at })
    const sent = await h.dispatch.send({ roomId: room.room_id, clientMessageId: 'm-2', body: '@codex 再加卸载段', mentions: [CODEX], mode: 'implement' })
    assert.ok(sent.ok)
    assert.equal(sent.dispatches.length, 1)
    await h.elapseStartWindow()
    assert.deepEqual(h.executor.calls.continue.map(c => c.sessionId), [exec.executor_session_id])
    assert.equal(h.executor.calls.start.length, 1)
  } finally { await h.close() }
})
