/**
 * T018 — 停止的服务路径（spec FR-007 / UX-004；design §5「停止」；AC-006）。
 *
 * 先写 stop operation 再调 F002 stop：「点了停止后进程重启」时对账能把它识别为主动停止（design §5 对账表）。
 * 能力位 `stop = false` 的入口是「执行器不支持」，不得写成「后续版本开放」。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { stopOperationIdOf } from '@qiaozhi/orkest-core-domain'

import { ZCODE, at, dispatchHarness } from './support/dispatch-harness.ts'

test('stop = true：先落 stop operation、再调 F002 stop；收到 stopped 后 ExecutionRef stopped、Dispatch settled、operation settled', async () => {
  const h = await dispatchHarness()
  try {
    h.executors.setCapabilities('codex', { stop: true })
    const { dispatchId, executionId, sessionId } = await h.dispatched()
    await h.emit(sessionId, { kind: 'text', delta: '写到一半', ...at(1) })
    let opAtCall: string | undefined
    const realStop = h.executors.stop.bind(h.executors)
    h.executors.stop = async req => { opAtCall = h.f.operations.get(stopOperationIdOf(dispatchId))?.state; return realStop(req) }
    const r = await h.dispatch.stop(dispatchId)
    assert.equal('state' in r ? r.state : r.code, 'submitted', '停止请求已送达，结论由事件给出')
    assert.equal(opAtCall, 'pending', 'F002 stop 被调用时 stop operation 已落盘')
    assert.deepEqual(h.executors.calls.stop, [{ sessionId }])
    await h.emit(sessionId, { kind: 'status', state: 'stopped', ...at(2) })
    assert.equal(h.f.store.get('executions', executionId)?.observed_state, 'stopped')
    assert.equal(h.f.store.get('dispatches', dispatchId)?.state, 'settled')
    assert.deepEqual([h.f.operations.get(stopOperationIdOf(dispatchId))?.state, h.f.operations.get(stopOperationIdOf(dispatchId))?.outcome], ['settled', 'stopped'])
  } finally { await h.f.close() }
})

test('stop = false（zcode）：拒绝并写明「<执行器> 不支持停止」，不写「后续版本」，不落 operation、不调 F002', async () => {
  const h = await dispatchHarness()
  try {
    h.executors.setCapabilities('zcode', { stop: false })
    const { dispatchId } = await h.dispatched('m-1', '@zcode 干活', [ZCODE.comboRef])
    const r = await h.dispatch.stop(dispatchId)
    assert.equal('state' in r, false, '应为结构化拒绝')
    if (!('state' in r)) {
      assert.equal(r.code, 'capability_unsupported')
      assert.match(r.message, /zcode.*不支持停止/)
      assert.doesNotMatch(r.message, /后续版本/)
    }
    assert.equal(h.f.operations.get(stopOperationIdOf(dispatchId)), undefined)
    assert.deepEqual(h.executors.calls.stop, [])
  } finally { await h.f.close() }
})

test('F002 拒绝停止：stop operation 落 failed(拒绝码)，并把拒绝原样返回', async () => {
  const h = await dispatchHarness()
  try {
    h.executors.setCapabilities('codex', { stop: true })
    const { dispatchId } = await h.dispatched()
    h.executors.reject('stop', 'not_deliverable')
    const r = await h.dispatch.stop(dispatchId)
    assert.equal('state' in r ? r.state : r.code, 'stop_rejected')
    assert.deepEqual([h.f.operations.get(stopOperationIdOf(dispatchId))?.state, h.f.operations.get(stopOperationIdOf(dispatchId))?.outcome], ['failed', 'not_deliverable'])
  } finally { await h.f.close() }
})

test('重复点停止：F002 只收到一次；返回当前状态', async () => {
  const h = await dispatchHarness()
  try {
    h.executors.setCapabilities('codex', { stop: true })
    const { dispatchId } = await h.dispatched()
    await h.dispatch.stop(dispatchId)
    const again = await h.dispatch.stop(dispatchId)
    assert.equal('state' in again ? again.state : again.code, 'submitted')
    assert.equal(h.executors.calls.stop.length, 1)
  } finally { await h.f.close() }
})

test('不在可停止状态（启动窗口内 / 已结算）：返回当前状态，不作用于执行器', async () => {
  const h = await dispatchHarness()
  try {
    h.executors.setCapabilities('codex', { stop: true })
    const r = await h.send('m-1', '@codex 干活')
    assert.ok(r.ok)
    const pending = await h.dispatch.stop(r.dispatches[0]!.dispatch_id)
    assert.equal('state' in pending ? pending.state : pending.code, 'pending_start')
    await h.elapse()
    const d = r.dispatches[0]!.dispatch_id
    const sessionId = h.f.store.list('executions')[0]!.executor_session_id
    await h.emit(sessionId, { kind: 'turn_completed', ...at(1) })
    const settled = await h.dispatch.stop(d)
    assert.equal('state' in settled ? settled.state : settled.code, 'settled')
    assert.deepEqual(h.executors.calls.stop, [])
  } finally { await h.f.close() }
})

test('停止请求发出后轮次先自然结束：stop operation 以实际终态结算（completed），Dispatch settled', async () => {
  const h = await dispatchHarness()
  try {
    h.executors.setCapabilities('codex', { stop: true })
    const { dispatchId, sessionId } = await h.dispatched()
    await h.dispatch.stop(dispatchId)
    await h.emit(sessionId, { kind: 'turn_completed', ...at(1) })
    assert.deepEqual([h.f.operations.get(stopOperationIdOf(dispatchId))?.state, h.f.operations.get(stopOperationIdOf(dispatchId))?.outcome], ['settled', 'completed'])
    assert.equal(h.f.store.get('dispatches', dispatchId)?.state, 'settled')
  } finally { await h.f.close() }
})

test('执行状态未知（unknown）时停止：拒绝并提示先重新探测或放弃', async () => {
  const h = await dispatchHarness()
  try {
    h.executors.setCapabilities('codex', { stop: true })
    const { executionId, dispatchId } = await h.dispatched()
    const e = h.f.store.get('executions', executionId)!
    await h.f.store.put('executions', { ...e, observed_state: 'unknown' })
    const r = await h.dispatch.stop(dispatchId)
    assert.equal('state' in r ? r.state : r.code, 'execution_unknown')
    assert.deepEqual(h.executors.calls.stop, [])
  } finally { await h.f.close() }
})

test('F011-CODE-005：停止请求丢失（stop operation 停在 pending、执行仍在跑）——超过补发间隔再停会按原操作补发；刚发出的不重复发', async () => {
  const h = await dispatchHarness()
  try {
    h.executors.setCapabilities('codex', { stop: true })
    const { dispatchId, sessionId, executionId } = await h.dispatched()
    // 模拟：begin 已落盘、F002 stop 没送达就崩溃（只有 pending 的 stop operation）
    await h.f.operations.begin({ operation_id: stopOperationIdOf(dispatchId), kind: 'stop', dispatch_id: dispatchId, execution_id: executionId, intent: { session_id: sessionId } }, '2026-01-01T00:00:00.000Z')
    const r = await h.dispatch.stop(dispatchId)
    assert.equal('state' in r ? r.state : r.code, 'submitted')
    assert.deepEqual(h.executors.calls.stop, [{ sessionId }], '旧的 pending 停止：补发一次')
    const again = await h.dispatch.stop(dispatchId)
    assert.equal('state' in again ? again.state : again.code, 'submitted')
    assert.equal(h.executors.calls.stop.length, 1, '刚补发过（operation 创建时刻不变，但补发时刻记在本次）：间隔内不重复发')
  } finally { await h.f.close() }
})

test('F011-CODE-005：补发时执行器报错，但执行已进入终态——不记停止失败', async () => {
  const h = await dispatchHarness()
  try {
    h.executors.setCapabilities('codex', { stop: true })
    const { dispatchId, sessionId, executionId } = await h.dispatched()
    await h.f.operations.begin({ operation_id: stopOperationIdOf(dispatchId), kind: 'stop', dispatch_id: dispatchId, execution_id: executionId, intent: { session_id: sessionId } }, '2026-01-01T00:00:00.000Z')
    const realStop = h.executors.stop.bind(h.executors)
    h.executors.stop = async () => { await h.emit(sessionId, { kind: 'status', state: 'stopped', ...at(9) }); void realStop; throw Object.assign(new Error('not running'), {}) }
    const r = await h.dispatch.stop(dispatchId)
    assert.equal('state' in r ? r.state : r.code, 'settled', '执行已终态：返回当前派工，不报停止失败')
    assert.notEqual(h.f.operations.get(stopOperationIdOf(dispatchId))?.state, 'failed')
  } finally { await h.f.close() }
})
