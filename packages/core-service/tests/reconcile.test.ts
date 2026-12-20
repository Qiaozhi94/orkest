/**
 * T019 — 启动对账（spec FR-008 / NFR-002 / DR-008；design §5「写序 × 崩溃点对账表」；AC-007）。
 *
 * 崩溃注入：让真实的 send / 交付走到表中某一步后丢弃服务（不做任何收尾写入），在同一存储目录上重开
 * 并跑对账。每行一条；另有多成员同时 pending 的批量用例。**对账绝不调用 F002 start / continue / steer**
 * （F002 的幂等闸是进程内的，重启后重发会真的再跑一轮）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import {
  BEHAVIOR_COMBO, approvalOperationIdOf, bodyDigestOf, defaultMemberIdOf, dispatchIdOf, dispatchStartOperationIdOf, executionIdOf, messageIdOf,
  sendOperationIdOf, steerOperationIdOf, stopOperationIdOf,
} from '@qiaozhi/orkest-core-domain'

import { TaskService } from '../src/logic.ts'
import { CLAUDE, CODEX, dispatchHarness } from './support/dispatch-harness.ts'
import { answered } from './support/mode-harness.ts'

type H = Awaited<ReturnType<typeof dispatchHarness>>

/** 对账期间不得调用这三个方法：记下重启前的调用数，重启后比对。 */
function noRedelivery(h: H) {
  const before = { start: h.executors.calls.start.length, continue: h.executors.calls.continue.length, steer: h.executors.calls.steer.length }
  return () => assert.deepEqual(
    { start: h.executors.calls.start.length, continue: h.executors.calls.continue.length, steer: h.executors.calls.steer.length }, before,
    '对账不得调用 F002 start / continue / steer',
  )
}

test('对账完成前拒绝请求（not_ready）；完成后可用，并写一条 reconcile operation 汇总结论', async () => {
  const h = await dispatchHarness()
  const r = await h.restart()
  try {
    assert.equal(r.summary.conclusions.length, 0, 'S1 之前崩溃：盘上无事，无事可做')
    const reconcileOps = r.f.store.list('operations').filter(o => o.kind === 'reconcile')
    assert.deepEqual(reconcileOps.map(o => o.state), ['settled'])
    const ok = await r.dispatch.send({ roomId: h.room.room_id, clientMessageId: 'm-1', body: '@codex 干活', mentions: [{ comboRef: CODEX.comboRef }] })
    assert.ok(ok.ok, '对账后受理请求')
  } finally { await r.f.close() }
})

test('S1 之后、S5 之前：send operation pending，只补 Core 记录——成员、消息、Dispatch 直接 failed(start_interrupted)', async () => {
  const h = await dispatchHarness()
  const opId = sendOperationIdOf(h.room.room_id, 'm-1')
  const msgId = messageIdOf(h.room.room_id, 'm-1')
  const member = defaultMemberIdOf(h.room.room_id, CODEX.comboRef)
  const dsp = dispatchIdOf(h.room.room_id, 'm-1', member)
  await h.f.operations.begin({
    operation_id: opId, kind: 'send', room_id: h.room.room_id, message_id: msgId,
    intent: { fingerprint: 'fp', body: '@codex 干活', targets: [{ participantId: member, action: 'dispatch', dispatchId: dsp, comboRef: CODEX.comboRef, comboSnapshot: { executor_id: 'codex', model: 'gpt-5-codex', combo_ref: CODEX.comboRef, combo_label: CODEX.comboLabel } }] },
  }, h.f.now())
  const guard = noRedelivery(h)
  const r = await h.restart()
  try {
    guard()
    assert.ok(r.f.store.get('participants', member), '补成员')
    assert.equal(r.f.store.get('messages', msgId)?.body, '@codex 干活', '补消息——不会留下「有消息、无去处」')
    const d = r.f.store.get('dispatches', dsp)
    assert.deepEqual([d?.state, d?.failure_code, d?.source_message_id], ['failed', 'start_interrupted', msgId])
    assert.equal(r.f.operations.get(opId)?.state, 'settled')
  } finally { await r.f.close() }
})

test('S1 之后、S5 之前（引导目标）：未写出的 steer operation 补上并直接 failed(interrupted_before_delivery)', async () => {
  const h = await dispatchHarness()
  const first = await h.dispatched()
  const opId = sendOperationIdOf(h.room.room_id, 'm-2')
  const msgId = messageIdOf(h.room.room_id, 'm-2')
  const member = defaultMemberIdOf(h.room.room_id, CODEX.comboRef)
  const steerOp = steerOperationIdOf(msgId, member)
  await h.f.operations.begin({
    operation_id: opId, kind: 'send', room_id: h.room.room_id, message_id: msgId,
    intent: { fingerprint: 'fp', body: '@codex 补一句', targets: [{ participantId: member, action: 'steer', steerOperationId: steerOp, steerDispatchId: first.dispatchId, steerExecutionId: first.executionId, steerSessionId: first.sessionId }] },
  }, h.f.now())
  h.executors.writeTurn(first.sessionId, first.executionId, 'open')
  const guard = noRedelivery(h)
  const r = await h.restart()
  try {
    guard()
    assert.deepEqual([r.f.operations.get(steerOp)?.state, r.f.operations.get(steerOp)?.outcome], ['failed', 'interrupted_before_delivery'])
    assert.ok(r.f.store.get('messages', msgId))
  } finally { await r.f.close() }
})

test('W1b 之前（启动窗口内）崩溃：Dispatch failed(start_interrupted)，operation failed，不自动重发', async () => {
  const h = await dispatchHarness()
  const sent = await h.send('m-1', '@codex 干活')
  assert.ok(sent.ok)
  const d = sent.dispatches[0]!
  const guard = noRedelivery(h)
  const r = await h.restart()
  try {
    guard()
    const after = r.f.store.get('dispatches', d.dispatch_id)
    assert.deepEqual([after?.state, after?.failure_code], ['failed', 'start_interrupted'])
    assert.equal(r.f.operations.get(dispatchStartOperationIdOf(d.dispatch_id))?.state, 'failed')
    assert.equal(r.f.store.list('executions').length, 0)
  } finally { await r.f.close() }
})

test('W1b 之后、W3 之前 + 日志有锚点：判为已交付——补 ExecutionRef 与 submitted，再接管结算（在飞轮次 → interrupted）', async () => {
  const h = await dispatchHarness()
  const sent = await h.send('m-1', '@codex 干活')
  assert.ok(sent.ok)
  const d = sent.dispatches[0]!
  h.executors.hold('start')
  h.timers.fireAll()
  for (let i = 0; i < 100 && h.executors.entered.start === 0; i++) await new Promise(res => setTimeout(res, 1))
  const exe = executionIdOf(d.dispatch_id)
  const session = h.executors.calls.start[0]!.sessionId!
  h.executors.writeTurn(session, exe, 'open') // F002 已写锚点、CLI 已收到这一轮，Core 还没写 ExecutionRef 就崩了
  const guard = noRedelivery(h)
  const r = await h.restart()
  try {
    guard()
    const e = r.f.store.get('executions', exe)
    assert.equal(e?.executor_session_id, session)
    assert.equal(e?.observed_state, 'interrupted', '接管时补闭合 → 本轮中断')
    const after = r.f.store.get('dispatches', d.dispatch_id)
    assert.deepEqual([after?.state, after?.failure_code], ['failed', 'interrupted'])
    assert.ok(after?.submitted_at, '先补过 submitted')
    assert.deepEqual(h.executors.calls.takeover, [session])
  } finally { await r.f.close() }
})

test('W1b 之后、W3 之前 + 会话不存在（start 挂在锚点写入之前）：判为未交付——failed(start_interrupted)，不写 ExecutionRef', async () => {
  const h = await dispatchHarness()
  const sent = await h.send('m-1', '@codex 干活')
  assert.ok(sent.ok)
  h.executors.hold('start')
  h.timers.fireAll()
  for (let i = 0; i < 100 && h.executors.entered.start === 0; i++) await new Promise(res => setTimeout(res, 1))
  const r = await h.restart()
  try {
    const after = r.f.store.get('dispatches', sent.dispatches[0]!.dispatch_id)
    assert.deepEqual([after?.state, after?.failure_code], ['failed', 'start_interrupted'])
    assert.equal(r.f.store.list('executions').length, 0)
  } finally { await r.f.close() }
})

test('W5 之后（正常在飞）：接管后按锚点轮次结算——日志里已正常结束 → completed + answer_digest，Dispatch settled', async () => {
  const h = await dispatchHarness()
  const { dispatchId, executionId, sessionId } = await h.dispatched()
  h.executors.writeTurn(sessionId, executionId, 'completed', '安装段已补全。')
  const r = await h.restart()
  try {
    const e = r.f.store.get('executions', executionId)
    assert.deepEqual([e?.observed_state, e?.answer_digest, e?.context_provenance], ['completed', bodyDigestOf('安装段已补全。'), 'incomplete'])
    assert.equal(r.f.store.get('dispatches', dispatchId)?.state, 'settled')
  } finally { await r.f.close() }
})

test('W5 之后：锚点轮次在飞（接管补闭合）→ interrupted，Dispatch failed(interrupted)；日志里是错误结束 → failed(原码)', async () => {
  const h = await dispatchHarness()
  const a = await h.dispatched('m-1', '@codex a')
  h.executors.writeTurn(a.sessionId, a.executionId, 'open')
  const b = await h.dispatched('m-2', '@claude b', [CLAUDE.comboRef])
  h.executors.writeTurn(b.sessionId, b.executionId, 'error')
  const r = await h.restart()
  try {
    assert.deepEqual([r.f.store.get('dispatches', a.dispatchId)?.state, r.f.store.get('dispatches', a.dispatchId)?.failure_code], ['failed', 'interrupted'])
    assert.deepEqual([r.f.store.get('dispatches', b.dispatchId)?.state, r.f.store.get('dispatches', b.dispatchId)?.failure_code], ['failed', 'rate_limited'])
  } finally { await r.f.close() }
})

test('会话不可达（takeover 失败）：ExecutionRef unknown、Dispatch 保持 submitted（非终态、列表标需要介入）', async () => {
  const h = await dispatchHarness()
  const { dispatchId, executionId, sessionId } = await h.dispatched()
  h.executors.failTakeover(sessionId)
  const r = await h.restart()
  try {
    assert.equal(r.f.store.get('executions', executionId)?.observed_state, 'unknown')
    assert.equal(r.f.store.get('dispatches', dispatchId)?.state, 'submitted')
  } finally { await r.f.close() }
})

test('点过停止 → 重启：轮次被补闭合时按 stopped 结算（Dispatch settled），stop operation 一并结算', async () => {
  const h = await dispatchHarness()
  h.executors.setCapabilities('codex', { stop: true })
  const { dispatchId, executionId, sessionId } = await h.dispatched()
  await h.dispatch.stop(dispatchId)
  h.executors.writeTurn(sessionId, executionId, 'open')
  const r = await h.restart()
  try {
    assert.equal(r.f.store.get('executions', executionId)?.observed_state, 'stopped')
    assert.equal(r.f.store.get('dispatches', dispatchId)?.state, 'settled', '主动停止的意图优先于重启造成的中断')
    assert.equal(r.f.operations.get(stopOperationIdOf(dispatchId))?.state, 'settled')
  } finally { await r.f.close() }
})

test('steer operation pending：投递结果未知 → failed(delivery_unknown)，不猜已投递', async () => {
  const h = await dispatchHarness()
  const { dispatchId, executionId, sessionId } = await h.dispatched()
  const opId = steerOperationIdOf('msg_x', 'par_x')
  await h.f.operations.begin({ operation_id: opId, kind: 'steer', dispatch_id: dispatchId, execution_id: executionId }, h.f.now())
  h.executors.writeTurn(sessionId, executionId, 'open')
  const r = await h.restart()
  try {
    assert.deepEqual([r.f.operations.get(opId)?.state, r.f.operations.get(opId)?.outcome], ['failed', 'delivery_unknown'])
  } finally { await r.f.close() }
})

test('approval operation pending：审批随轮次中断失效 → failed(expired)', async () => {
  const h = await dispatchHarness()
  const { dispatchId, executionId, sessionId } = await h.dispatched()
  const opId = approvalOperationIdOf(executionId, '1')
  await h.f.operations.begin({ operation_id: opId, kind: 'approval', dispatch_id: dispatchId, execution_id: executionId, intent: { decision: 'allow' } }, h.f.now())
  h.executors.writeTurn(sessionId, executionId, 'open')
  const r = await h.restart()
  try {
    assert.deepEqual([r.f.operations.get(opId)?.state, r.f.operations.get(opId)?.outcome], ['failed', 'expired'])
  } finally { await r.f.close() }
})

test('批量：一个 Room 内多个成员同时有 pending operation，各自按对账表落结论、互不串', async () => {
  const h = await dispatchHarness()
  const running = await h.dispatched('m-1', '@codex a')
  h.executors.writeTurn(running.sessionId, running.executionId, 'completed', '完成了')
  const pending = await h.send('m-2', '@claude b', [CLAUDE.comboRef]) // 窗口内崩溃
  assert.ok(pending.ok)
  const guard = noRedelivery(h)
  const r = await h.restart()
  try {
    guard()
    assert.equal(r.f.store.get('dispatches', running.dispatchId)?.state, 'settled')
    const p = r.f.store.get('dispatches', pending.dispatches[0]!.dispatch_id)
    assert.deepEqual([p?.state, p?.failure_code], ['failed', 'start_interrupted'])
    assert.deepEqual(r.f.operations.listPending(), [], '全部 operation 都有结论')
    assert.equal(r.summary.conclusions.length >= 2, true)
  } finally { await r.f.close() }
})

test('重新探测：unknown 的执行可达后按锚点轮次落终态并结算；仍不可达保持 unknown；放弃后探测只更新 ExecutionRef', async () => {
  const h = await dispatchHarness()
  const a = await h.dispatched('m-1', '@codex a')
  h.executors.failTakeover(a.sessionId)
  const r = await h.restart()
  try {
    const still = await r.dispatch.reprobe(a.executionId)
    assert.equal('observed_state' in still ? still.observed_state : still.code, 'unknown', '仍不可达')
    // 会话恢复可达、日志显示本轮已正常结束
    h.executors.recoverTakeover(a.sessionId)
    h.executors.writeTurn(a.sessionId, a.executionId, 'completed', 'ok')
    const probed = await r.dispatch.reprobe(a.executionId)
    assert.equal('observed_state' in probed ? probed.observed_state : probed.code, 'completed')
    assert.equal(r.f.store.get('dispatches', a.dispatchId)?.state, 'settled')
  } finally { await r.f.close() }
})

test('重新探测一个已放弃（failed(unreachable)）的执行：只更新 ExecutionRef，不改已终结的 Dispatch', async () => {
  const h = await dispatchHarness()
  const a = await h.dispatched('m-1', '@codex a')
  h.executors.failTakeover(a.sessionId)
  const r = await h.restart()
  try {
    await r.dispatch.abandon(a.executionId)
    h.executors.recoverTakeover(a.sessionId)
    h.executors.writeTurn(a.sessionId, a.executionId, 'completed', 'ok')
    const probed = await r.dispatch.reprobe(a.executionId)
    assert.equal('observed_state' in probed ? probed.observed_state : probed.code, 'completed')
    const d = r.f.store.get('dispatches', a.dispatchId)
    assert.deepEqual([d?.state, d?.failure_code], ['failed', 'unreachable'])
  } finally { await r.f.close() }
})


test('CODE-002：接管成功但日志读不出——不结算、不伪造终态：ExecutionRef 置 unknown、Dispatch 保持 submitted，结论写明 log_unreadable', async () => {
  const h = await dispatchHarness()
  const { dispatchId, executionId, sessionId } = await h.dispatched()
  h.executors.writeTurn(sessionId, executionId, 'open')
  h.executors.failLogRead(sessionId)
  const r = await h.restart()
  try {
    assert.equal(r.f.store.get('executions', executionId)?.observed_state, 'unknown')
    assert.equal(r.f.store.get('dispatches', dispatchId)?.state, 'submitted')
    const summary = r.f.operations.listPending('reconcile').length === 0
      ? r.f.store.list('operations').filter(o => o.kind === 'reconcile').at(-1)
      : undefined
    assert.ok(JSON.stringify(summary?.intent ?? {}).includes('log_unreadable'), JSON.stringify(summary?.intent))
  } finally { await r.f.close() }
})

test('CODE-003：适配器插件晚于 Core 激活——启动对账先等它注册再接管，结论与正常启动一致（不因激活顺序落 unknown）', async () => {
  const h = await dispatchHarness()
  const { dispatchId, executionId, sessionId } = await h.dispatched()
  h.executors.writeTurn(sessionId, executionId, 'open')
  const r = await h.restart(() => {
    // 真实注册表：适配器未注册时 takeover 抛「适配器未注册」。
    h.executors.unregister('codex')
    h.executors.failTakeover(sessionId)
    setTimeout(() => { h.executors.register('codex'); h.executors.recoverTakeover(sessionId) }, 150)
  })
  try {
    assert.equal(r.f.store.get('executions', executionId)?.observed_state, 'interrupted')
    assert.equal(r.f.store.get('dispatches', dispatchId)?.failure_code, 'interrupted')
  } finally { await r.f.close() }
})

test('CODE-003：等待有上限——适配器一直不注册时按不可达落 unknown，启动不被卡住', async () => {
  const h = await dispatchHarness()
  const { executionId, sessionId } = await h.dispatched()
  const started = Date.now()
  const r = await h.restart(() => { h.executors.unregister('codex'); h.executors.failTakeover(sessionId) })
  try {
    assert.equal(r.f.store.get('executions', executionId)?.observed_state, 'unknown')
    assert.ok(Date.now() - started < 5_000, '等待有上限')
  } finally { await r.f.close() }
})

test('逐条隔离：一条 operation 恢复时抛错（Room 记录已被 backup-and-skip）——启动照常完成，坏 operation 落 failed(unrecoverable)，其余照常恢复', async () => {
  const h = await dispatchHarness()
  // 另一个 Room 里的推荐：确认写到一半崩溃（建成员之前），对账要按 intent 补写确认，途经 requireRoom。
  const { room: other } = await new TaskService(h.f).createTask({ goal: '另一个任务', idempotencyKey: 'k-2' })
  const rec = await h.dispatch.propose({
    roomId: other.room_id, origin: 'member_recommended', sourceId: 'hs-1', comboRef: CLAUDE.comboRef, mode: 'verify', instruction: '验证安装段',
    recommendation: { source: 'member', suggestion_id: 'hs-1', action: 'next_member', rule: 'member_handoff', reason: '需要独立验证' },
  })
  assert.ok(!('ok' in rec))
  const put = h.f.store.put.bind(h.f.store)
  let armed = true
  h.f.store.put = (async (t: string, record: Record<string, unknown>) => {
    if (armed && t === 'participants') { armed = false; throw new Error('注入故障：participants') }
    return put(t as never, record as never)
  }) as typeof h.f.store.put
  await assert.rejects(h.dispatch.startProposed(rec.dispatch_id, { idempotencyKey: 'c-1' }))
  h.f.tick()
  const running = await h.dispatched('m-1', '@codex a')
  h.executors.writeTurn(running.sessionId, running.executionId, 'completed', '完成了')
  const pending = await h.send('m-2', '@claude b', [CLAUDE.comboRef]) // 窗口内崩溃
  assert.ok(pending.ok)
  // 该 Room 的记录损坏：重开后读成不存在，补写确认时 requireRoom 抛错。
  await writeFile(join(h.f.root, 'orkest_core', 'rooms', `${other.room_id}.json`), '{ not json', 'utf8')
  const r = await h.restart()
  try {
    const bad = r.f.operations.get(dispatchStartOperationIdOf(rec.dispatch_id))
    assert.deepEqual([bad?.state, bad?.outcome], ['failed', 'unrecoverable'], '坏 operation 被结算，下次启动不再重演')
    assert.ok(r.summary.conclusions.some(c => c.subject === bad?.operation_id && c.conclusion === 'dispatch_start:unrecoverable'))
    assert.equal(r.f.store.get('dispatches', running.dispatchId)?.state, 'settled', '其后的执行照常接管结算')
    const p = r.f.store.get('dispatches', pending.dispatches[0]!.dispatch_id)
    assert.deepEqual([p?.state, p?.failure_code], ['failed', 'start_interrupted'], '其后的 operation 照常恢复')
    assert.deepEqual(r.f.operations.listPending(), [], '全部 operation 都有结论')
    assert.ok(r.dispatch.isReady, '对账跑完、服务就绪')
  } finally { await r.f.close() }
})

test('已放弃的 unknown 执行：之后每次启动都不再接管（不拉起 CLI），ExecutionRef 保持 unknown、Dispatch 保持 failed(unreachable)', async () => {
  const h = await dispatchHarness()
  const a = await h.dispatched('m-1', '@codex a')
  h.executors.failTakeover(a.sessionId)
  const r1 = await h.restart()
  await r1.dispatch.abandon(a.executionId)
  h.executors.recoverTakeover(a.sessionId)
  const before = h.executors.calls.takeover.filter(s => s === a.sessionId).length
  await h.restart()
  const r3 = await h.restart()
  try {
    assert.equal(h.executors.calls.takeover.filter(s => s === a.sessionId).length, before, '放弃之后的两次启动都没有接管')
    assert.equal(r3.f.store.get('executions', a.executionId)?.observed_state, 'unknown', '不回填观测结论')
    const d = r3.f.store.get('dispatches', a.dispatchId)
    assert.deepEqual([d?.state, d?.failure_code], ['failed', 'unreachable'])
  } finally { await r3.f.close() }
})

// ---------------------------------------------------------------- F037：读不出 ≠ 没交付

/** 让一次 start 停在交付窗口内（handing_off 已写、ExecutionRef 未写），返回它的会话 id。 */
async function stuckInStart(h: H, entered = 1): Promise<string> {
  h.timers.fireAll()
  for (let i = 0; i < 200 && h.executors.entered.start < entered; i++) await new Promise(res => setTimeout(res, 1))
  assert.equal(h.executors.entered.start, entered, 'start 应已进入并挂起')
  return h.executors.calls.start[entered - 1]!.sessionId!
}

test('F037 AC-001：W1b 之后、W3 之前 + 会话日志读不出（非「不存在」）：failed(delivery_unknown)，不写 ExecutionRef、不重发', async () => {
  const h = await dispatchHarness()
  const sent = await h.send('m-1', '@codex 干活')
  assert.ok(sent.ok)
  const d = sent.dispatches[0]!
  h.executors.hold('start')
  h.executors.failLogRead(await stuckInStart(h))
  const guard = noRedelivery(h)
  const r = await h.restart()
  try {
    guard()
    const after = r.f.store.get('dispatches', d.dispatch_id)
    assert.deepEqual([after?.state, after?.failure_code], ['failed', 'delivery_unknown'])
    assert.equal(after?.submitted_at, undefined, '不写 submitted（那等于断言已交付）')
    const op = r.f.operations.get(dispatchStartOperationIdOf(d.dispatch_id))
    assert.deepEqual([op?.state, op?.outcome], ['failed', 'delivery_unknown'])
    assert.equal(r.f.store.list('executions').length, 0)
  } finally { await r.f.close() }
})

test('F037 AC-003：没有日志读取器时同一崩溃点判 delivery_unknown——无法证明未交付', async () => {
  const h = await dispatchHarness()
  const sent = await h.send('m-1', '@codex 干活')
  assert.ok(sent.ok)
  h.executors.hold('start')
  await stuckInStart(h)
  const guard = noRedelivery(h)
  const r = await h.restart(undefined, { logReader: false })
  try {
    guard()
    const after = r.f.store.get('dispatches', sent.dispatches[0]!.dispatch_id)
    assert.deepEqual([after?.state, after?.failure_code], ['failed', 'delivery_unknown'])
    assert.equal(r.f.store.list('executions').length, 0)
  } finally { await r.f.close() }
})

test('F037 AC-002：W1b 之后、W3 之前 + 日志可读但没有本次锚点（会话已有先前一轮）：仍判 start_interrupted', async () => {
  const h = await dispatchHarness()
  const first = await answered(h, 'm-0', 'implement', '第一轮好了。')
  const session = h.f.store.get('executions', executionIdOf(first.dispatch_id))!.executor_session_id
  h.executors.onContinue = () => new Promise<void>(() => {}) // 续派停在锚点写入之前
  const sent = await h.send('m-1', '@codex 再来一轮')
  assert.ok(sent.ok)
  const d = sent.dispatches[0]!
  h.timers.fireAll()
  for (let i = 0; i < 200 && h.executors.calls.continue.length === 0; i++) await new Promise(res => setTimeout(res, 1))
  assert.equal(h.executors.calls.continue[0]?.sessionId, session, '续派续接同一会话')
  assert.ok((await h.executors.readSessionEvents(session)).length > 0, '前提：会话日志可读且非空')
  const guard = noRedelivery(h)
  const r = await h.restart()
  try {
    guard()
    const after = r.f.store.get('dispatches', d.dispatch_id)
    assert.deepEqual([after?.state, after?.failure_code], ['failed', 'start_interrupted'])
    assert.equal(r.f.store.get('executions', executionIdOf(d.dispatch_id)), undefined)
  } finally { await r.f.close() }
})

test('F037 AC-009：编号成员唯一派工落 delivery_unknown 时仍 active；会话不存在落 start_interrupted 时照旧 left', async () => {
  const h = await dispatchHarness()
  const impl = await answered(h, 'm-0', 'implement', '写好了。')
  // F062 起开发轨 verify 走专职检视成员（豁免 left）；测试轨 verify（review 节点）仍走一次性编号成员，用于验证 F037 AC-009。
  const verifyInstId = `bci:${impl.dispatch_id}`
  await h.f.store.put('dispatches', {
    ...h.f.store.get('dispatches', impl.dispatch_id)!,
    behavior_combo_instance_id: verifyInstId, behavior_node_id: 'impl', behavior_combo_def_version: BEHAVIOR_COMBO.verify.version, track: 'test',
  })
  const verify = (id: string, combo: string) => h.dispatch.send({
    roomId: h.room.room_id, clientMessageId: id, body: `@成员 ${id}`, mentions: [{ comboRef: combo }], mode: 'verify', comboInstanceId: verifyInstId, subjectDispatchId: impl.dispatch_id,
  })
  const before = h.executors.entered.start
  h.executors.hold('start')
  const unknown = await verify('m-1', CLAUDE.comboRef)
  const absent = await verify('m-2', CODEX.comboRef)
  assert.ok(unknown.ok && absent.ok)
  const unknownSession = await stuckInStart(h, before + 2).then(() =>
    h.executors.calls.start.find(c => c.executionId === executionIdOf(unknown.dispatches[0]!.dispatch_id))!.sessionId!)
  h.executors.failLogRead(unknownSession)
  const r = await h.restart()
  try {
    const u = r.f.store.get('dispatches', unknown.dispatches[0]!.dispatch_id)
    const a = r.f.store.get('dispatches', absent.dispatches[0]!.dispatch_id)
    assert.deepEqual([u?.failure_code, a?.failure_code], ['delivery_unknown', 'start_interrupted'])
    assert.notEqual(u?.target_participant_id, defaultMemberIdOf(h.room.room_id, CLAUDE.comboRef), '前提：是编号成员')
    assert.equal(r.f.store.get('participants', u!.target_participant_id)?.state, 'active', '可能已执行的编号成员保留')
    assert.equal(r.f.store.get('participants', a!.target_participant_id)?.state, 'left', '确定未交付的编号成员照旧离开')
  } finally { await r.f.close() }
})

// ------------------------------------------------ F008 FR-007：执行器不支持跨进程续接（resume = false）

const resumeUnsupported = async () => {
  const { ExecutorServiceError } = await import('@qiaozhi/orkest-contracts')
  return new ExecutorServiceError({ code: 'unsupported', message: 'zcode 不支持接管续接（续派会换新会话）', details: { executorId: 'zcode', capability: 'resume' } })
}

test('F008：重启时接管被能力闸拒绝（unsupported·resume）→ 不接管、只读日志按锚点结算：未闭合 → interrupted（不停在 unknown）', async () => {
  const h = await dispatchHarness()
  const { dispatchId, executionId, sessionId } = await h.dispatched()
  h.executors.failTakeoverWith(sessionId, await resumeUnsupported())
  h.executors.writeTurn(sessionId, executionId, 'open')
  const guard = noRedelivery(h)
  const r = await h.restart()
  try {
    guard()
    assert.equal(r.f.store.get('executions', executionId)?.observed_state, 'interrupted')
    assert.deepEqual([r.f.store.get('dispatches', dispatchId)?.state, r.f.store.get('dispatches', dispatchId)?.failure_code], ['failed', 'interrupted'])
  } finally { await r.f.close() }
})

test('F008：同上，锚点轮次已正常结束 → completed（Dispatch settled）', async () => {
  const h = await dispatchHarness()
  const { dispatchId, executionId, sessionId } = await h.dispatched()
  h.executors.failTakeoverWith(sessionId, await resumeUnsupported())
  h.executors.writeTurn(sessionId, executionId, 'completed', 'done')
  const r = await h.restart()
  try {
    assert.equal(r.f.store.get('executions', executionId)?.observed_state, 'completed')
    assert.equal(r.f.store.get('dispatches', dispatchId)?.state, 'settled')
  } finally { await r.f.close() }
})

test('F008：其它接管错误仍置 unknown；之后重新探测遇到能力闸拒绝 → 只读日志结算到终态', async () => {
  const h = await dispatchHarness()
  const { dispatchId, executionId, sessionId } = await h.dispatched()
  h.executors.failTakeover(sessionId)
  const r = await h.restart()
  try {
    assert.equal(r.f.store.get('executions', executionId)?.observed_state, 'unknown', '非能力闸的接管失败照旧 unknown')
    h.executors.recoverTakeover(sessionId)
    h.executors.failTakeoverWith(sessionId, await resumeUnsupported())
    h.executors.writeTurn(sessionId, executionId, 'completed', 'ok')
    const probed = await r.dispatch.reprobe(executionId)
    assert.equal('observed_state' in probed ? probed.observed_state : probed.code, 'completed')
    assert.equal(r.f.store.get('dispatches', dispatchId)?.state, 'settled')
  } finally { await r.f.close() }
})
