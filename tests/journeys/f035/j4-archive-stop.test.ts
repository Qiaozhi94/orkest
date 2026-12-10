/**
 * T104 / FR-007 / AC-008；承接 T015。
 * 从真实 Cordis 广播 workspace/session-stop 入场，执行器层在发布时点归因、Core 按事件流结算；假 CLI 独立送达停止
 * 终态，避免把广播返回当结算。另一成员保持运行；原会话续派、重启与新执行不带旧原因。
 * 手动停止基线真实跑绿；归档原因尚未实现，只把此旅程标为 todo（不模拟 Core 标记）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { accepted, CLAUDE, createHarness, stamp, waitFor } from './harness.ts'

async function stopping(archive: boolean) {
  const h = await createHarness()
  try {
    const { room } = await h.room(archive ? '归档停止' : '手动停止')
    const roomId = room.room_id
    const first = await h.send(roomId, '成员 A')
    const second = await h.send(roomId, '成员 B', { comboRef: CLAUDE })
    const exec1 = await h.execution(roomId, first.dispatch_id)
    const exec2 = await h.execution(roomId, second.dispatch_id)
    assert.notEqual(exec1.executor_session_id, exec2.executor_session_id)
    await h.emit(exec1.executor_session_id, { kind: 'status', state: 'running', ...stamp })
    await h.emit(exec2.executor_session_id, { kind: 'status', state: 'running', ...stamp })
    // 先等两个可见状态，再由真实上游广播进入 Core；终态由假 CLI 之后送达。
    await h.ended(roomId, first.dispatch_id, 'running')
    await h.ended(roomId, second.dispatch_id, 'running')
    if (archive) {
      await (h.ctx as unknown as { parallel(event: string, payload: { sessionId: string }): Promise<void> })
        .parallel('workspace/session-stop', { sessionId: exec1.executor_session_id })
    } else accepted(await h.services.dispatch.stop({ dispatchId: first.dispatch_id }))
    await h.emit(exec1.executor_session_id, { kind: 'status', state: 'stopped', ...stamp })
    await h.ended(roomId, first.dispatch_id, 'stopped')
    const stopped = await h.execution(roomId, first.dispatch_id)
    const cause = (stopped as typeof stopped & { stop_cause?: string }).stop_cause
    assert.equal(cause, archive ? 'dsh_archive' : undefined, archive ? '归档停止应可归因' : '手动停止不能冒充归档')
    assert.equal(h.stops.length, 1, '停止请求实际到达一个假 CLI，其它成员没有收到停止请求')
    // F035-CODE-008：执行终态先落盘、派工结算随后在串行队列里完成，`ended` 只等前者——派工终态另行有界等待，不读早了。
    await waitFor(async () => (await h.view(roomId)).dispatches.find(d => d.dispatch_id === first.dispatch_id)?.state === 'settled', '派工结算')
    assert.equal((await h.execution(roomId, second.dispatch_id)).observed_state, 'running', '另一个成员不受归档影响')

    const next = await h.send(roomId, '停止后续派', { participantId: first.target_participant_id })
    const exec3 = await h.execution(roomId, next.dispatch_id)
    assert.equal(exec3.executor_session_id, exec1.executor_session_id, '同实例续派仍续接原会话（#19）')
    assert.equal((exec3 as typeof exec3 & { stop_cause?: string }).stop_cause, undefined)
    await h.emit(exec3.executor_session_id, { kind: 'text', delta: 'AFTER_STOP' , ...stamp })
    await h.emit(exec3.executor_session_id, { kind: 'turn_completed', ...stamp })
    await h.ended(roomId, next.dispatch_id)
    await h.emit(exec2.executor_session_id, { kind: 'turn_completed', ...stamp })
    await h.ended(roomId, second.dispatch_id)
    await h.restart()
    const after = await h.execution(roomId, first.dispatch_id)
    assert.equal((after as typeof after & { stop_cause?: string }).stop_cause, cause, '停止原因真实持久化，历史不回填')
    const last = await h.send(roomId, '重启后续派', { participantId: first.target_participant_id })
    const exec4 = await h.execution(roomId, last.dispatch_id)
    assert.equal(exec4.executor_session_id, exec1.executor_session_id, '跨实例接管同一会话')
    await h.emit(exec4.executor_session_id, { kind: 'status', state: 'stopped', ...stamp })
    await h.ended(roomId, last.dispatch_id, 'stopped')
    assert.equal(((await h.execution(roomId, last.dispatch_id)) as typeof exec4 & { stop_cause?: string }).stop_cause, undefined, '下一次普通停止不继承归档原因')
  } finally { await h.close() }
}

test('J4 基线：手动停止不带归档原因，另一成员继续运行，同成员原会话可续派与接管', () => stopping(false))
test('J4 归档：广播后异步停止带 dsh_archive，其它成员不受影响，续派不带旧原因', () => stopping(true))

test('J4 归档停止被拒（F035-CODE-003）：轮次照常运行；之后用户手动停止不带 dsh_archive', async () => {
  const h = await createHarness()
  try {
    const { room } = await h.room('归档停止被拒')
    const d = await h.send(room.room_id, '成员 A')
    const e = await h.execution(room.room_id, d.dispatch_id)
    await h.emit(e.executor_session_id, { kind: 'status', state: 'running', ...stamp })
    await h.ended(room.room_id, d.dispatch_id, 'running')
    const proc = await h.process(e.executor_session_id)
    const stop = proc.stop
    proc.stop = async () => { throw new Error('archive stop rejected') }
    await (h.ctx as unknown as { parallel(event: string, payload: { sessionId: string }): Promise<void> })
      .parallel('workspace/session-stop', { sessionId: e.executor_session_id })
    await new Promise(r => setTimeout(r, 25))
    assert.equal((await h.execution(room.room_id, d.dispatch_id)).observed_state, 'running', '停止被拒：轮次照常运行')
    proc.stop = stop
    accepted(await h.services.dispatch.stop({ dispatchId: d.dispatch_id }))
    await h.emit(e.executor_session_id, { kind: 'status', state: 'stopped', ...stamp })
    await h.ended(room.room_id, d.dispatch_id, 'stopped')
    const after = await h.execution(room.room_id, d.dispatch_id)
    assert.deepEqual([after.observed_state, after.stop_cause], ['stopped', undefined])
  } finally { await h.close() }
})

test('J4 两次归档（F035-CODE-007 Round 4）：Core 队列积压时第一次停止迟到被拒、第二次成功 → 仍带 dsh_archive', async () => {
  const h = await createHarness()
  try {
    const { room } = await h.room('两次归档 + 积压')
    const d = await h.send(room.room_id, '成员 A')
    const e = await h.execution(room.room_id, d.dispatch_id)
    await h.emit(e.executor_session_id, { kind: 'status', state: 'running', ...stamp })
    await h.ended(room.room_id, d.dispatch_id, 'running')
    // 积压：暂缓 Core 的下一次 executions 写入（检视方复现的做法），其后的事件都排在串行队列里、未被处理。
    const store = h.store as unknown as { put(table: string, record: unknown): Promise<unknown> }
    const put = store.put.bind(store)
    let entered!: () => void
    const held = new Promise<void>(resolve => { entered = resolve })
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    let armed = true
    store.put = async (table, record) => {
      if (armed && table === 'executions') { armed = false; entered(); await gate }
      return put(table, record)
    }
    await h.emit(e.executor_session_id, { kind: 'status', state: 'awaiting_approval', ...stamp })
    await held
    const proc = await h.process(e.executor_session_id)
    const stop = proc.stop
    let rejectFirst!: (error: Error) => void
    proc.stop = () => new Promise((_resolve, reject) => { rejectFirst = reject })
    const archive = () => (h.ctx as unknown as { parallel(event: string, payload: { sessionId: string }): Promise<void> })
      .parallel('workspace/session-stop', { sessionId: e.executor_session_id })
    await archive()
    proc.stop = stop
    await archive()
    rejectFirst(new Error('first archive stop rejected late'))
    await new Promise(r => setTimeout(r, 25))
    release()
    await h.emit(e.executor_session_id, { kind: 'status', state: 'stopped', ...stamp })
    await h.ended(room.room_id, d.dispatch_id, 'stopped')
    const after = await h.execution(room.room_id, d.dispatch_id)
    assert.deepEqual([after.observed_state, after.stop_cause], ['stopped', 'dsh_archive'])
    assert.equal(h.stops.length, 1, '第二次停止实际到达假 CLI')
  } finally { await h.close() }
})
