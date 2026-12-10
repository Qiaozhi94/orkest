/**
 * F011 T014（`FR-009`、`IR-002`、`TR-003`、`AC-009`、`AC-014`；design §5「先停再关」处理表，DOC-003 / 004 / 013）——WindDown：
 * - 预览：在飞派工（含交付中 handing_off）、待确认推荐与排期分列；`stoppable = false` 写明原因（状态未知 / 执行器不支持停止）；
 *   指纹 = 三个集合的 id 排序拼接的 sha256（与列出顺序无关，集合变了即变）；
 * - 逐项处理：推荐 reject、排期 cancelSchedule、pending_start 撤销、handing_off 等它交出去再停、submitted 停止并等执行终态与审批账本结清；
 * - 任一项失败（停止被拒 / 状态未知 / 超时）→ 失败码 `stop_failed:<dispatchId>:<原因>`，已停的保持停止；
 * - 全部完成 → 队列内复查（无在飞、无待答审批、无未处理推荐）才算成功。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { dispatchStartOperationIdOf, executionIdOf } from '@qiaozhi/orkest-core-domain'
import type { Dispatch } from '@qiaozhi/orkest-core-domain'

import { CoordinatorService } from '../src/logic.ts'
import { WindDown } from '../src/wind-down.ts'
import { CLAUDE, CODEX, DEFAULT_FACTS, ZCODE, at, dispatchHarness } from './support/dispatch-harness.ts'
import { delivered, reload, sendMode } from './support/mode-harness.ts'

type H = Awaited<ReturnType<typeof dispatchHarness>>

async function harness(timeoutMs = 2_000) {
  const h = await dispatchHarness({ f005: { facts: () => DEFAULT_FACTS } })
  const coordinator = new CoordinatorService({ ...h.f, comboFacts: async () => DEFAULT_FACTS }, h.dispatch)
  coordinator.attach()
  h.executors.setCapabilities('codex', { stop: true })
  h.executors.setCapabilities('claude-code', { stop: true })
  h.executors.setCapabilities('zcode', { stop: false })
  const wind = new WindDown({
    store: h.f.store, operations: h.f.operations, dispatch: h.dispatch, coordinator, executors: h.executors,
    inQueue: h.dispatch.lifecycleHost.inQueue, pendingApprovals: h.dispatch.lifecycleHost.pendingApprovals, timeoutMs, pollMs: 5,
  })
  return { h, coordinator, wind }
}

/** 停止请求到达后，执行器随即报 stopped（模拟真实 CLI 中断当前轮）。 */
function stopsPromptly(h: H): void {
  const real = h.executors.stop.bind(h.executors)
  h.executors.stop = async req => {
    await real(req)
    setTimeout(() => { void h.emit(req.sessionId, { kind: 'status', state: 'stopped', ...at(9) }) }, 5)
  }
}

let n = 0
async function propose(h: H, notBefore?: number): Promise<Dispatch> {
  const id = `hs-${++n}`
  const r = await h.dispatch.propose({
    roomId: h.room.room_id, origin: 'member_recommended', sourceId: id, comboRef: CLAUDE.comboRef, mode: 'implement', instruction: '接着做',
    recommendation: { source: 'member', suggestion_id: id, action: notBefore === undefined ? 'next_member' : 'pause_until_quota', rule: 'member_handoff', reason: 'r' },
    ...(notBefore === undefined ? {} : { notBefore }),
  })
  assert.ok(!('ok' in r))
  return r
}

test('预览：在飞（submitted / pending_start / handing_off）与推荐、排期分列；状态未知、不支持停止置灰并写明原因；指纹与顺序无关、集合变即变', async () => {
  const { h, wind } = await harness()
  try {
    const running = await delivered(h, 'm-1', 'implement')
    const unknown = await delivered(h, 'm-2', 'implement', [CLAUDE.comboRef])
    await h.f.store.put('executions', { ...h.f.store.get('executions', executionIdOf(unknown.dispatch_id))!, observed_state: 'unknown' })
    const noStop = await delivered(h, 'm-3', 'implement', [ZCODE.comboRef])
    const rec = await propose(h)
    const sched = await propose(h, Date.UTC(2026, 9, 12, 12))
    const p1 = await wind.preview({ taskId: h.task.task_id })
    const byId = new Map(p1.inFlight.map(i => [i.dispatchId, i]))
    assert.deepEqual([...byId.keys()].sort(), [running.dispatch_id, unknown.dispatch_id, noStop.dispatch_id].sort())
    assert.deepEqual([byId.get(running.dispatch_id)?.phase, byId.get(running.dispatch_id)?.stoppable, byId.get(running.dispatch_id)?.mode], ['submitted', true, 'implement'])
    assert.equal(byId.get(running.dispatch_id)?.combo, CODEX.comboLabel)
    assert.deepEqual([byId.get(unknown.dispatch_id)?.stoppable, byId.get(unknown.dispatch_id)?.reason], [false, '状态未知：先重新探测或放弃'])
    assert.equal(byId.get(noStop.dispatch_id)?.stoppable, false)
    assert.match(byId.get(noStop.dispatch_id)?.reason ?? '', /等它跑完再关/u)
    assert.deepEqual([p1.proposals, p1.schedules], [[rec.dispatch_id], [sched.dispatch_id]])
    assert.equal(wind.fingerprint({ taskId: h.task.task_id }), p1.fingerprint)
    // 成员都在飞，再发会被在飞分流挡住：直接写一条 pending_start（启动窗口里的派工）。
    const pending = { ...running, dispatch_id: 'dsp_pending', idempotency_key: 'dsp_pending', state: 'pending_start' as const, submitted_at: undefined, context_refs: undefined, created_at: h.f.now() }
    await h.f.store.put('dispatches', pending)
    const p2 = await wind.preview({ taskId: h.task.task_id })
    assert.notEqual(p2.fingerprint, p1.fingerprint)
    assert.equal(p2.inFlight.find(i => i.dispatchId === pending.dispatch_id)?.phase, 'pending_start')
    await h.f.operations.begin({ operation_id: dispatchStartOperationIdOf(pending.dispatch_id), kind: 'dispatch_start', dispatch_id: pending.dispatch_id }, h.f.now())
    await h.f.operations.advance(dispatchStartOperationIdOf(pending.dispatch_id), 'handing_off')
    assert.equal((await wind.preview({ taskId: h.task.task_id })).inFlight.find(i => i.dispatchId === pending.dispatch_id)?.phase, 'handing_off')
  } finally { await h.f.close() }
})

test('逐项处理成功：推荐作废、排期取消、pending_start 撤销、submitted 停止并等到终态；复查通过；被停止的经 stop operation 结算', async () => {
  const { h, wind } = await harness()
  try {
    stopsPromptly(h)
    const running = await delivered(h, 'm-1', 'implement')
    const rec = await propose(h)
    const sched = await propose(h, Date.UTC(2026, 9, 12, 12))
    const queued = await sendMode(h, 'm-2', 'discuss', [CLAUDE.comboRef])
    const targets = wind.targetsOf({ taskId: h.task.task_id })
    const r = await wind.close({ scope: { taskId: h.task.task_id }, targets })
    assert.deepEqual(r, { ok: true })
    assert.deepEqual([reload(h, rec.dispatch_id).state, reload(h, sched.dispatch_id).state, reload(h, queued.dispatch_id).state], ['cancelled', 'cancelled', 'cancelled'])
    assert.deepEqual([reload(h, running.dispatch_id).state, h.f.store.get('executions', executionIdOf(running.dispatch_id))?.observed_state], ['settled', 'stopped'])
    assert.equal(h.executors.calls.stop.length, 1)
  } finally { await h.f.close() }
})

test('重做不重复停止：已到终态的跳过（NFR-001）', async () => {
  const { h, wind } = await harness()
  try {
    stopsPromptly(h)
    await delivered(h, 'm-1', 'implement')
    const targets = wind.targetsOf({ taskId: h.task.task_id })
    assert.deepEqual(await wind.close({ scope: { taskId: h.task.task_id }, targets }), { ok: true })
    assert.deepEqual(await wind.close({ scope: { taskId: h.task.task_id }, targets }), { ok: true })
    assert.equal(h.executors.calls.stop.length, 1)
  } finally { await h.f.close() }
})

test('一个停不下来（执行器拒绝）：失败码写明派工与原因；另一个已停的保持停止', async () => {
  const { h, wind } = await harness()
  try {
    stopsPromptly(h)
    const a = await delivered(h, 'm-1', 'implement')
    const b = await delivered(h, 'm-2', 'implement', [CLAUDE.comboRef])
    let calls = 0
    const stop = h.executors.stop.bind(h.executors)
    h.executors.stop = async req => { calls++; if (req.sessionId === h.f.store.get('executions', executionIdOf(b.dispatch_id))?.executor_session_id) { h.executors.rejectWith('stop', 'not_deliverable', '会话正忙'); } return stop(req) }
    const r = await wind.close({ scope: { taskId: h.task.task_id }, targets: wind.targetsOf({ taskId: h.task.task_id }) })
    assert.ok('fail' in r)
    assert.match(r.fail, new RegExp(`^stop_failed:${b.dispatch_id}:`, 'u'))
    assert.equal(reload(h, a.dispatch_id).state, 'settled', '已停下的保持停止')
    assert.equal(reload(h, b.dispatch_id).state, 'submitted')
    assert.ok(calls >= 2)
  } finally { await h.f.close() }
})

test('状态未知不停、直接失败；停止后等不到终态 → 超时失败', async () => {
  const { h, wind } = await harness(80)
  try {
    const u = await delivered(h, 'm-1', 'implement')
    await h.f.store.put('executions', { ...h.f.store.get('executions', executionIdOf(u.dispatch_id))!, observed_state: 'unknown' })
    const r1 = await wind.close({ scope: { taskId: h.task.task_id }, targets: wind.targetsOf({ taskId: h.task.task_id }) })
    assert.ok('fail' in r1 && r1.fail.startsWith(`stop_failed:${u.dispatch_id}:状态未知`), JSON.stringify(r1))
    assert.equal(h.executors.calls.stop.length, 0)
    await h.f.store.put('executions', { ...h.f.store.get('executions', executionIdOf(u.dispatch_id))!, observed_state: 'running' })
    const r2 = await wind.close({ scope: { taskId: h.task.task_id }, targets: wind.targetsOf({ taskId: h.task.task_id }) })
    assert.ok('fail' in r2 && r2.fail.startsWith(`stop_failed:${u.dispatch_id}:`) && r2.fail.includes('超时'), JSON.stringify(r2))
  } finally { await h.f.close() }
})

test('交付中（handing_off）：等它进入 submitted 再停', async () => {
  const { h, wind } = await harness()
  try {
    stopsPromptly(h)
    const d = await sendMode(h, 'm-1', 'implement')
    const opId = dispatchStartOperationIdOf(d.dispatch_id)
    await h.f.operations.begin({ operation_id: opId, kind: 'dispatch_start', dispatch_id: d.dispatch_id }, h.f.now())
    await h.f.operations.advance(opId, 'handing_off')
    const closing = wind.close({ scope: { taskId: h.task.task_id }, targets: wind.targetsOf({ taskId: h.task.task_id }) })
    await new Promise(r => setTimeout(r, 20))
    assert.equal(reload(h, d.dispatch_id).state, 'pending_start', '交付中的不撤销')
    // 模拟交付完成：写 ExecutionRef 与 submitted（交付临界段之后的那一步）。
    await h.f.store.put('executions', {
      execution_id: executionIdOf(d.dispatch_id), dispatch_id: d.dispatch_id, sequence: 1, executor_id: 'codex', runtime_id: 'local', executor_session_id: 'ses-h',
      observed_state: 'running', cold_start: true, last_observed_at: h.f.now(),
    })
    await h.f.store.put('dispatches', { ...reload(h, d.dispatch_id), state: 'submitted', submitted_at: h.f.now() })
    h.executors.stop = async req => { h.executors.calls.stop.push(req); setTimeout(() => { void h.f.store.put('dispatches', { ...reload(h, d.dispatch_id), state: 'settled', settled_at: h.f.now() }) }, 5) }
    assert.deepEqual(await closing, { ok: true })
    assert.equal(h.executors.calls.stop.length, 1)
  } finally { await h.f.close() }
})

test('复查不符（闸期间出现新的在飞派工）→ 失败', async () => {
  const { h, wind } = await harness()
  try {
    const targets = wind.targetsOf({ taskId: h.task.task_id })
    await sendMode(h, 'm-1', 'implement')
    const r = await wind.close({ scope: { taskId: h.task.task_id }, targets })
    assert.ok('fail' in r && r.fail.includes('复查'), JSON.stringify(r))
  } finally { await h.f.close() }
})
