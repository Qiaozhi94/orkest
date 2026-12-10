/**
 * F035 T015（FR-007 / AC-008）：成员会话被 dsh「停止并归档」→ 派工结算为停止，执行记录带 `stop_cause: 'dsh_archive'`。
 *
 * 归因由执行器层在发布时点定下（`orkest/stop-archived`，带停止请求的身份），Core 只按事件流顺序簿记：结算成 stopped 时该执行
 * 还有未被拒的归档请求即写原因，所有终态清除；停止被拒（`stop-failed`）只撤销同一身份（F035-CODE-003 / 006 / 007）。覆盖：
 * 多个成员会话只标被归档的那个、归档后轮次照常完成、迟到的归因与停止事件、停止被拒、用户停止优先、旧执行 / 同一执行旧请求的
 * 迟到失败、Core 消费积压。发布时点的归因（两种监听器顺序）由 executor-shared 的 `archive-contract.test.ts` 覆盖，真实广播入场由旅程 J4 覆盖。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { stopArchivedEvent, stopFailedEvent } from '@qiaozhi/orkest-contracts'

import { at, CLAUDE, dispatchHarness } from './support/dispatch-harness.ts'

const archived = (executionId: string, requestId = 'agent#1') => stopArchivedEvent({ executionId, requestId })
const failed = (executionId: string, requestId = 'agent#1') => stopFailedEvent('stop rejected', { executionId, requestId })

test('归档下达的停止 → 结算为 stopped 并带 dsh_archive；没有归因的停止不带原因', async () => {
  for (const archive of [true, false]) {
    const h = await dispatchHarness()
    try {
      const ids = await h.dispatched()
      await h.emit(ids.sessionId, { kind: 'status', state: 'running', ...at(1) })
      if (archive) await h.emit(ids.sessionId, { ...archived(ids.executionId), ...at(2) })
      assert.equal(h.f.store.get('executions', ids.executionId)?.observed_state, 'running', '归因不结算轮次')
      await h.emit(ids.sessionId, { kind: 'status', state: 'stopped', ...at(3) })
      const exec = h.f.store.get('executions', ids.executionId)!
      assert.deepEqual([exec.observed_state, exec.stop_cause], ['stopped', archive ? 'dsh_archive' : undefined])
      assert.equal(h.f.store.get('dispatches', ids.dispatchId)?.state, 'settled')
    } finally { await h.f.close() }
  }
})

test('多个成员会话：只标被归档的那个；另一个停止不带原因', async () => {
  const h = await dispatchHarness()
  try {
    const a = await h.dispatched('m-a', '@codex A')
    const b = await h.dispatched('m-b', '@claude B', [CLAUDE.comboRef])
    assert.notEqual(a.sessionId, b.sessionId)
    for (const s of [a, b]) await h.emit(s.sessionId, { kind: 'status', state: 'running', ...at(1) })
    await h.emit(a.sessionId, { ...archived(a.executionId), ...at(2) })
    await h.emit(a.sessionId, { kind: 'status', state: 'stopped', ...at(2) })
    await h.emit(b.sessionId, { kind: 'status', state: 'stopped', ...at(2) })
    assert.equal(h.f.store.get('executions', a.executionId)?.stop_cause, 'dsh_archive')
    const other = h.f.store.get('executions', b.executionId)!
    assert.deepEqual([other.observed_state, other.stop_cause], ['stopped', undefined])
  } finally { await h.f.close() }
})

test('归档后轮次照常完成 → 不带原因、簿记清除；迟到的归因与停止事件不改写终态；同会话续派的新执行停止不带旧原因', async () => {
  const h = await dispatchHarness()
  try {
    const first = await h.dispatched('m-1', '@codex 一')
    await h.emit(first.sessionId, { kind: 'status', state: 'running', ...at(1) })
    await h.emit(first.sessionId, { ...archived(first.executionId), ...at(2) })
    await h.emit(first.sessionId, { kind: 'turn_completed', ...at(2) })
    await h.emit(first.sessionId, { ...archived(first.executionId, 'agent#2'), ...at(3) })
    await h.emit(first.sessionId, { kind: 'status', state: 'stopped', ...at(3) })
    const done = h.f.store.get('executions', first.executionId)!
    assert.deepEqual([done.observed_state, done.stop_cause], ['completed', undefined])

    const next = await h.dispatched('m-2', '@codex 二')
    assert.equal(next.sessionId, first.sessionId, '续派续接原会话')
    assert.notEqual(next.executionId, first.executionId)
    await h.emit(next.sessionId, { kind: 'status', state: 'running', ...at(4) })
    await h.emit(next.sessionId, { kind: 'status', state: 'stopped', ...at(5) })
    const stopped = h.f.store.get('executions', next.executionId)!
    assert.deepEqual([stopped.observed_state, stopped.stop_cause], ['stopped', undefined], '旧执行的归因不污染续派')
  } finally { await h.f.close() }
})

test('F035-CODE-003：归档下达的停止被执行器拒绝（stop-failed）→ 撤销该归因；之后的停止不带归档原因', async () => {
  const h = await dispatchHarness()
  try {
    const ids = await h.dispatched()
    await h.emit(ids.sessionId, { kind: 'status', state: 'running', ...at(1) })
    await h.emit(ids.sessionId, { ...archived(ids.executionId), ...at(2) })
    await h.emit(ids.sessionId, { ...failed(ids.executionId), ...at(2) })
    assert.equal(h.f.store.get('executions', ids.executionId)?.observed_state, 'running', '停止失败不结算轮次')
    await h.emit(ids.sessionId, { kind: 'status', state: 'stopped', ...at(3) })
    const exec = h.f.store.get('executions', ids.executionId)!
    assert.deepEqual([exec.observed_state, exec.stop_cause], ['stopped', undefined])
  } finally { await h.f.close() }
})

test('F035-CODE-003：有归档归因、用户又在 Orkest 里点了停止 → 按用户停止结算，不套归档原因', async () => {
  const h = await dispatchHarness()
  try {
    h.executors.setCapabilities('codex', { stop: true })
    const ids = await h.dispatched()
    await h.emit(ids.sessionId, { kind: 'status', state: 'running', ...at(1) })
    await h.emit(ids.sessionId, { ...archived(ids.executionId), ...at(2) })
    const stopped = await h.dispatch.stop(ids.dispatchId)
    assert.ok(!('code' in stopped), JSON.stringify(stopped))
    await h.emit(ids.sessionId, { kind: 'status', state: 'stopped', ...at(2) })
    const exec = h.f.store.get('executions', ids.executionId)!
    assert.deepEqual([exec.observed_state, exec.stop_cause], ['stopped', undefined])
  } finally { await h.f.close() }
})

test('F035-CODE-006：旧执行的停止失败迟到（同会话已续派、新执行也被归档）→ 只撤销旧执行的归因，新执行仍带 dsh_archive；对照组同', async () => {
  for (const order of ['late', 'control'] as const) {
    const h = await dispatchHarness()
    try {
      const a = await h.dispatched('m-1', '@codex 一')
      await h.emit(a.sessionId, { kind: 'status', state: 'running', ...at(1) })
      await h.emit(a.sessionId, { ...archived(a.executionId), ...at(2) })
      await h.emit(a.sessionId, { kind: 'turn_completed', ...at(2) })
      const b = await h.dispatched('m-2', '@codex 二')
      assert.equal(b.sessionId, a.sessionId)
      await h.emit(b.sessionId, { kind: 'status', state: 'running', ...at(3) })
      await h.emit(b.sessionId, { ...archived(b.executionId, 'agent#2'), ...at(3) })
      // A 那次停止的失败：迟到组在 B 结算前到，对照组在 B 结算后到。
      if (order === 'late') await h.emit(b.sessionId, { ...failed(a.executionId), ...at(4) })
      await h.emit(b.sessionId, { kind: 'status', state: 'stopped', ...at(5) })
      if (order === 'control') await h.emit(b.sessionId, { ...failed(a.executionId), ...at(6) })
      const exec = h.f.store.get('executions', b.executionId)!
      assert.deepEqual([exec.observed_state, exec.stop_cause], ['stopped', 'dsh_archive'], order)
    } finally { await h.f.close() }
  }
})

test('F035-CODE-007：同一执行两次归档（中间取消过归档），第一次请求的失败迟到 / 先到 / 结算后到 → 第二次的归因不受影响', async () => {
  for (const order of ['late', 'before-second', 'after-settled'] as const) {
    const h = await dispatchHarness()
    try {
      const ids = await h.dispatched()
      await h.emit(ids.sessionId, { kind: 'status', state: 'running', ...at(1) })
      await h.emit(ids.sessionId, { ...archived(ids.executionId, 'agent#1'), ...at(2) })
      if (order === 'before-second') await h.emit(ids.sessionId, { ...failed(ids.executionId, 'agent#1'), ...at(3) })
      await h.emit(ids.sessionId, { ...archived(ids.executionId, 'agent#2'), ...at(4) })
      if (order === 'late') await h.emit(ids.sessionId, { ...failed(ids.executionId, 'agent#1'), ...at(5) })
      await h.emit(ids.sessionId, { kind: 'status', state: 'stopped', ...at(6) })
      if (order === 'after-settled') await h.emit(ids.sessionId, { ...failed(ids.executionId, 'agent#1'), ...at(7) })
      const exec = h.f.store.get('executions', ids.executionId)!
      assert.deepEqual([exec.observed_state, exec.stop_cause], ['stopped', 'dsh_archive'], order)
    } finally { await h.f.close() }
  }
})

test('F035-CODE-007 Round 4：Core 消费积压（事件一次性入流、未逐条处理）→ 结论只由流内顺序决定，与处理时机无关', async () => {
  // 第一次归档的请求被拒、第二次归档的请求成功：积压与否都带 dsh_archive；两次都被拒：积压与否都不带原因。
  for (const [secondFails, expected] of [[false, 'dsh_archive'], [true, undefined]] as const) {
    for (const backlog of [true, false]) {
      const h = await dispatchHarness()
      try {
        const ids = await h.dispatched()
        await h.emit(ids.sessionId, { kind: 'status', state: 'running', ...at(1) })
        const events = [
          { ...archived(ids.executionId, 'agent#1'), ...at(2) },
          { ...archived(ids.executionId, 'agent#2'), ...at(3) },
          { ...failed(ids.executionId, 'agent#1'), ...at(4) },
          ...(secondFails ? [{ ...failed(ids.executionId, 'agent#2'), ...at(5) }] : []),
          { kind: 'status' as const, state: 'stopped' as const, ...at(6) },
        ]
        if (backlog) {
          for (const event of events.slice(0, -1)) h.executors.emit(ids.sessionId, event)
          await h.emit(ids.sessionId, events.at(-1)!)
        } else for (const event of events) await h.emit(ids.sessionId, event)
        const exec = h.f.store.get('executions', ids.executionId)!
        assert.deepEqual([exec.observed_state, exec.stop_cause], ['stopped', expected], `secondFails=${secondFails} backlog=${backlog}`)
      } finally { await h.f.close() }
    }
  }
})
