/**
 * F014 T013（spec FR-014 / NFR-003；design §5「回收退出不进执行」；文档检视 F014-DOC-001）——Core 不受回收引起的退出影响。
 *
 * 竞态：Core 在执行器共享层的闸外判定会话还在、写下 `handing_off`，回收恰在此时结束进程并发出 `exited(cause: recycled)`。
 * 没有活动执行而有 handing_off 时 binding 会缓冲事件、attach 后回放——回放这条 exited 会让新执行以 process_exit 失败。
 * 锁：带 `cause: 'recycled'` 的 exited 在任何判断之前丢弃（不结算、不缓冲）；不带 cause 的照旧（对照）。
 */
import { test } from 'node:test'
import { isTurnEnd } from '../src/wiring.ts'
import assert from 'node:assert/strict'

import { bodyDigestOf, executionIdOf } from '@qiaozhi/orkest-core-domain'

import { ExecutorServiceError } from '@qiaozhi/orkest-contracts'

import { at, CLAUDE, CODEX, dispatchHarness } from './support/dispatch-harness.ts'

test('handing_off 窗口里收到回收退出：不缓冲，续派的新执行正常完成', async () => {
  const h = await dispatchHarness()
  try {
    const first = await h.dispatched('m-1', '@codex 先看看')
    await h.emit(first.sessionId, { kind: 'turn_completed', ...at(1) })
    h.executors.onContinue = async req => {
      h.executors.emit(req.sessionId, { kind: 'status', state: 'exited', cause: 'recycled', ...at(2) })
      h.executors.emit(req.sessionId, { kind: 'text', delta: '复活后的回答', ...at(3) })
      await new Promise(r => setTimeout(r, 10))
    }
    const second = await h.dispatched('m-2', '@codex 再补')
    await h.emit(second.sessionId, { kind: 'turn_completed', ...at(4) })
    const e2 = h.f.store.get('executions', second.executionId)!
    assert.equal(e2.observed_state, 'completed', '回收退出没有被回放成新执行的失败')
    assert.equal(e2.answer_digest, bodyDigestOf('复活后的回答'))
    assert.equal(h.f.store.get('dispatches', second.dispatchId)?.state, 'settled')
  } finally { await h.f.close() }
})

test('对照：不带 cause 的 exited 在同一窗口里照旧回放成新执行的 process_exit 失败', async () => {
  const h = await dispatchHarness()
  try {
    const first = await h.dispatched('m-1', '@codex 先看看')
    await h.emit(first.sessionId, { kind: 'turn_completed', ...at(1) })
    h.executors.onContinue = async req => {
      h.executors.emit(req.sessionId, { kind: 'status', state: 'exited', ...at(2) })
      await new Promise(r => setTimeout(r, 10))
    }
    const second = await h.dispatched('m-2', '@codex 再补')
    await new Promise(r => setTimeout(r, 20))
    const d2 = h.f.store.get('dispatches', second.dispatchId)!
    assert.deepEqual([d2.state, d2.failure_code], ['failed', 'process_exit'])
  } finally { await h.f.close() }
})

test('没有活动执行时的回收退出：不改任何执行与派工', async () => {
  const h = await dispatchHarness()
  try {
    const { dispatchId, executionId, sessionId } = await h.dispatched()
    await h.emit(sessionId, { kind: 'turn_completed', ...at(1) })
    const before = JSON.stringify([h.f.store.get('executions', executionId), h.f.store.get('dispatches', dispatchId)])
    await h.emit(sessionId, { kind: 'status', state: 'exited', cause: 'recycled', ...at(2) })
    assert.equal(JSON.stringify([h.f.store.get('executions', executionId), h.f.store.get('dispatches', dispatchId)]), before)
  } finally { await h.f.close() }
})

test('F014-CODE-009：回收引起的 exited 不算轮次结束（executionEvents 不据它结束）；崩溃退出算', () => {
  const at = { at: 1, elapsedMs: 0 }
  assert.equal(isTurnEnd({ kind: 'status', state: 'exited', cause: 'recycled', ...at } as never), false)
  assert.equal(isTurnEnd({ kind: 'status', state: 'exited', ...at } as never), true)
})

test('F014-CODE-024：被拒的续派留下的 error 不回放到下一条派工；下一条正常完成', async () => {
  const h = await dispatchHarness()
  try {
    const first = await h.dispatched('m-1', '@codex 先看看')
    await h.emit(first.sessionId, { kind: 'turn_completed', ...at(1) })
    h.executors.onContinue = async req => {
      // 与真实 agent 同序：先发 error，再抛拒绝（executor-shared/src/agent.ts）。
      h.executors.emit(req.sessionId, { kind: 'error', code: 'process_exit', message: '进程正在结束', ...at(2) })
      await new Promise(r => setTimeout(r, 5))
      throw new ExecutorServiceError({ code: 'process_exit', message: '进程正在结束' })
    }
    await h.dispatch.send({ roomId: h.room.room_id, clientMessageId: 'm-2', body: '@codex 被拒', mentions: [{ comboRef: CODEX.comboRef }], mode: 'implement' } as never)
    await h.elapse()
    await h.dispatch.idle()
    const rejected = h.f.store.list('dispatches').find(d => d.source_message_id !== undefined && d.dispatch_id !== first.dispatchId)
    assert.equal(rejected?.state, 'failed', '这一条如实失败')

    h.executors.onContinue = undefined
    const third = await h.dispatched('m-3', '@codex 再来')
    await new Promise(r => setTimeout(r, 20))
    assert.equal(h.f.store.get('dispatches', third.dispatchId)?.state, 'submitted', '不被上一条的 error 带失败')
    await h.emit(third.sessionId, { kind: 'turn_completed', ...at(4) })
    assert.equal(h.f.store.get('dispatches', third.dispatchId)?.state, 'settled')
  } finally { await h.f.close() }
})

test('F014-CODE-027：两个会话同时交付，交付窗口里的事件各归各的执行', async () => {
  const h = await dispatchHarness()
  try {
    const started = await h.send('m-1', '@codex @claude 先看看', [CODEX.comboRef, CLAUDE.comboRef])
    if (!started.ok) throw new Error(started.code)
    await h.elapse()
    const sessions = started.dispatches.map(d => h.f.store.get('executions', executionIdOf(d.dispatch_id))!.executor_session_id)
    assert.equal(new Set(sessions).size, 2, '两个成员各一个会话')
    for (const sessionId of sessions) await h.emit(sessionId, { kind: 'turn_completed', ...at(1) })

    // 两边都进了 handing_off、都还没有活动执行时才发事件：这时按操作归属，缺会话过滤就全记到第一条交付上。
    let entered = 0
    h.executors.onContinue = async req => {
      entered += 1
      while (entered < 2) await new Promise(r => setTimeout(r, 1))
      h.executors.emit(req.sessionId, { kind: 'text', delta: `回答 ${req.sessionId}`, ...at(2) })
      await new Promise(r => setTimeout(r, 10))
    }
    const second = await h.send('m-2', '@codex @claude 再补', [CODEX.comboRef, CLAUDE.comboRef])
    if (!second.ok) throw new Error(second.code)
    await h.elapse()
    assert.equal(entered, 2, '两条交付确实重叠')

    for (const d of second.dispatches) {
      const exec = h.f.store.get('executions', executionIdOf(d.dispatch_id))!
      await h.emit(exec.executor_session_id, { kind: 'turn_completed', ...at(3) })
      const done = h.f.store.get('executions', exec.execution_id)!
      assert.equal(done.answer_digest, bodyDigestOf(`回答 ${exec.executor_session_id}`), '自己交付窗口里的事件回放给自己')
    }
  } finally { await h.f.close() }
})
