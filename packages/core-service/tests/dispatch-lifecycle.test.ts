/**
 * T016 — `orkestDispatch.send` 与派工链路（spec FR-002 / FR-003 / FR-004 / FR-006；design §5 S-1–S5、W0–W5；
 * AC-002 / AC-003 / AC-004）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { freezeCombo } from '@qiaozhi/orkest-contracts'
import { defaultMemberIdOf, executionIdOf, sessionIdOf } from '@qiaozhi/orkest-core-domain'

import { DispatchService, TaskService } from '../src/logic.ts'
import type { SendResult } from '../src/logic.ts'
import { coreFixture } from './support/core.ts'
import type { CoreFixture } from './support/core.ts'
import { FakeExecutors, ManualTimers } from './support/fake-executors.ts'
import { fakeScratch } from './support/fake-scratch.ts'

const CODEX = freezeCombo({ executorId: 'codex', configId: 'cli-login', model: 'gpt-5-codex', effort: 'medium' }, { adapter: 'Codex' })
const CLAUDE = freezeCombo({ executorId: 'claude-code', configId: 'cli-login', model: 'claude-sonnet-4-5', effort: 'high' }, { adapter: 'Claude Code' })
const COMBOS = new Map([[CODEX.comboRef, CODEX], [CLAUDE.comboRef, CLAUDE]])

async function setup(ready = true) {
  const f = await coreFixture()
  const executors = new FakeExecutors()
  const timers = new ManualTimers()
  const dispatch = new DispatchService({ ...f, executors, timers, fallbackWorkspace: '/repo', scratch: fakeScratch(), resolveCombo: ref => COMBOS.get(ref) })
  if (ready) dispatch.markReady()
  const { task, room } = await new TaskService(f).createTask({ goal: '把 README 的安装段补全', idempotencyKey: 'k-1' })
  // F033：缺省行为改由行为组合实例推出（实现结算后默认检视、冷启动新成员）。这里的用例测的是会话 / 交付机制，显式钉住「实现」。
  const send = (clientMessageId: string, body: string, refs: readonly string[] = [CODEX.comboRef]) =>
    dispatch.send({ roomId: room.room_id, clientMessageId, body, mentions: refs.map(comboRef => ({ comboRef })), mode: 'implement' })
  /** 让启动窗口到期并等交付跑完。 */
  const elapse = async () => { timers.fireAll(); await dispatch.idle() }
  return { f, executors, timers, dispatch, task, room, send, elapse }
}

function ok(result: SendResult) {
  assert.ok(result.ok, result.ok ? '' : `${result.code}: ${result.message}`)
  return result
}

async function writesOf(f: CoreFixture) {
  return { messages: f.store.list('messages').length, dispatches: f.store.list('dispatches').length, ops: f.store.list('operations').length }
}

// ------------------------------------------------ S-1 / S0：幂等与服务端校验

test('对账完成前（未 markReady）send 与撤销都返回 not_ready，什么都不写', async () => {
  const s = await setup(false)
  try {
    const r = await s.send('m-1', '@codex 干活')
    assert.deepEqual(r.ok ? 'ok' : r.code, 'not_ready')
    const c = await s.dispatch.cancelPendingStart('dsp_x')
    assert.equal('code' in c ? c.code : 'dispatch', 'not_ready')
    assert.deepEqual(await writesOf(s.f), { messages: 0, dispatches: 0, ops: 0 })
  } finally { await s.f.close() }
})

test('AC-003：没有 @ 的提交在服务端被拒并说明，不写消息、不建 Dispatch（绕过 UI 同样被拒）', async () => {
  const s = await setup()
  try {
    const r = await s.dispatch.send({ roomId: s.room.room_id, clientMessageId: 'm-1', body: '把 README 补全', mentions: [] })
    assert.equal(r.ok, false)
    if (!r.ok) { assert.equal(r.code, 'no_mention'); assert.match(r.message, /@/); assert.match(r.message, /后续版本/) }
    assert.deepEqual(await writesOf(s.f), { messages: 0, dispatches: 0, ops: 0 })
  } finally { await s.f.close() }
})

test('@ 了不可解析的目标：整条拒绝，什么都不写', async () => {
  const s = await setup()
  try {
    const r = await s.send('m-1', '@nobody 干活', ['nope/x/y/z'])
    assert.deepEqual(r.ok ? 'ok' : r.code, 'unknown_target')
    assert.deepEqual(await writesOf(s.f), { messages: 0, dispatches: 0, ops: 0 })
  } finally { await s.f.close() }
})

test('AC-002：@ 一个组合 → 建默认成员、写消息（mentions 为 participant id）、建 origin=user / adoption=pending 的 pending_start Dispatch', async () => {
  const s = await setup()
  try {
    const r = ok(await s.send('m-1', '@codex 把安装段补全'))
    const member = defaultMemberIdOf(s.room.room_id, CODEX.comboRef)
    assert.deepEqual(r.message.mentions, [member])
    assert.equal(r.dispatches.length, 1)
    const d = r.dispatches[0]!
    assert.deepEqual(
      [d.origin, d.adoption, d.state, d.target_participant_id, d.source_message_id, d.instruction, d.task_id],
      ['user', 'pending', 'pending_start', member, r.message.message_id, '@codex 把安装段补全', s.task.task_id],
    )
    assert.deepEqual(d.combo_snapshot, { executor_id: 'codex', config_id: 'cli-login', model: 'gpt-5-codex', effort: 'medium', combo_ref: CODEX.comboRef, combo_label: CODEX.comboLabel })
    assert.equal(s.executors.calls.start.length, 0, '启动窗口内不交给执行器')
    assert.equal(s.timers.size, 1)
  } finally { await s.f.close() }
})

test('同一客户端消息 id 重试：返回同一结果（不被自己的 pending_start 判为在飞），不产生第二条消息 / 成员 / Dispatch', async () => {
  const s = await setup()
  try {
    const first = ok(await s.send('m-1', '@codex 干活'))
    s.f.tick()
    const second = await s.send('m-1', '@codex 干活')
    assert.deepEqual(second, first)
    assert.equal(s.f.store.list('messages').length, 1)
    assert.equal(s.f.store.list('dispatches').length, 1)
    assert.equal(s.f.store.list('participants').filter(p => p.kind === 'agent').length, 1)
  } finally { await s.f.close() }
})

test('同一客户端消息 id 但正文不同：结构化拒绝（调用方 bug），不写任何新记录', async () => {
  const s = await setup()
  try {
    ok(await s.send('m-1', '@codex 干活'))
    const before = await writesOf(s.f)
    const r = await s.send('m-1', '@codex 干别的')
    assert.deepEqual(r.ok ? 'ok' : r.code, 'idempotency_conflict')
    assert.deepEqual(await writesOf(s.f), before)
  } finally { await s.f.close() }
})

test('启动窗口内再次 @ 同一成员：整条拒绝（正在启动），只有一个 Dispatch，窗口到期后 F002 只收到一次 start', async () => {
  const s = await setup()
  try {
    ok(await s.send('m-1', '@codex 干活'))
    const r = await s.send('m-2', '@codex 再补一句')
    assert.equal(r.ok, false)
    if (!r.ok) assert.match(r.message, /正在启动/)
    assert.equal(s.f.store.list('dispatches').length, 1)
    assert.equal(s.f.store.list('messages').length, 1)
    await s.elapse()
    assert.equal(s.executors.calls.start.length, 1)
  } finally { await s.f.close() }
})

// ------------------------------------------------ W0：窗口内撤销

test('AC-004：窗口内撤销 → cancelled，不调 F002、不产生 ExecutionRef；再撤销返回当前状态', async () => {
  const s = await setup()
  try {
    const d = ok(await s.send('m-1', '@codex 干活')).dispatches[0]!
    const cancelled = await s.dispatch.cancelPendingStart(d.dispatch_id)
    assert.equal('state' in cancelled ? cancelled.state : cancelled.code, 'cancelled')
    await s.elapse()
    assert.equal(s.executors.calls.start.length, 0)
    assert.equal(s.f.store.list('executions').length, 0)
    const again = await s.dispatch.cancelPendingStart(d.dispatch_id)
    assert.equal('state' in again ? again.state : again.code, 'cancelled')
  } finally { await s.f.close() }
})

// ------------------------------------------------ W1–W5：交付

test('窗口到期首派：start 用预分配的 session / execution id，ExecutionRef starting，Dispatch submitted 且写入来源清单', async () => {
  const s = await setup()
  try {
    const r = ok(await s.send('m-1', '@codex 干活'))
    const d = r.dispatches[0]!
    await s.elapse()
    const call = s.executors.calls.start[0]!
    assert.deepEqual(
      [call.executorId, call.sessionId, call.executionId, call.workspace, call.model, call.effort, call.configId],
      ['codex', sessionIdOf(d.dispatch_id), executionIdOf(d.dispatch_id), `/scratch/task-${d.task_id ?? ''}`, 'gpt-5-codex', 'medium', 'cli-login'],
    )
    assert.ok(call.prompt.includes('把 README 的安装段补全') && call.prompt.includes('@codex 干活'), '首派 = Task 目标 + instruction')
    const exec = s.f.store.get('executions', executionIdOf(d.dispatch_id))
    assert.deepEqual([exec?.observed_state, exec?.executor_session_id, exec?.cold_start, exec?.sequence], ['starting', sessionIdOf(d.dispatch_id), true, 1])
    assert.ok(exec?.started_at)
    const after = s.f.store.get('dispatches', d.dispatch_id)
    assert.deepEqual([after?.state, after?.context_sources], ['submitted', [s.task.task_id, r.message.message_id]])
    assert.ok(after?.submitted_at)
    assert.deepEqual(s.f.operations.listPending(), [], '全部 operation 已结算')
  } finally { await s.f.close() }
})

test('续派：会话在本进程存活 → continue 同一会话，prompt 只含上次来源消息之后的增量，cold_start = false', async () => {
  const s = await setup()
  try {
    const d1 = ok(await s.send('m-1', '@codex 先看看')).dispatches[0]!
    await s.elapse()
    await settle(s, d1.dispatch_id)
    const d2 = ok(await s.send('m-2', '@codex 再补卸载段')).dispatches[0]!
    await s.elapse()
    assert.equal(s.executors.calls.start.length, 1)
    const call = s.executors.calls.continue[0]!
    assert.deepEqual([call.sessionId, call.executionId], [sessionIdOf(d1.dispatch_id), executionIdOf(d2.dispatch_id)])
    assert.ok(call.prompt.includes('@codex 再补卸载段') && !call.prompt.includes('@codex 先看看') && !call.prompt.includes('把 README 的安装段补全'))
    assert.equal(s.f.store.get('executions', executionIdOf(d2.dispatch_id))?.cold_start, false)
  } finally { await s.f.close() }
})

test('续派：会话本进程不存活但 takeover 成功 → 先 takeover 再 continue', async () => {
  const s = await setup()
  try {
    const d1 = ok(await s.send('m-1', '@codex 先看看')).dispatches[0]!
    await s.elapse()
    await settle(s, d1.dispatch_id)
    s.executors.setAlive(sessionIdOf(d1.dispatch_id), false)
    ok(await s.send('m-2', '@codex 再补'))
    await s.elapse()
    assert.deepEqual(s.executors.calls.takeover, [sessionIdOf(d1.dispatch_id)])
    assert.equal(s.executors.calls.continue.length, 1)
  } finally { await s.f.close() }
})

test('续派：takeover 失败 → 换新会话按首派给上下文，记 rotated_from_session_id 与 cold_start', async () => {
  const s = await setup()
  try {
    const d1 = ok(await s.send('m-1', '@codex 先看看')).dispatches[0]!
    await s.elapse()
    await settle(s, d1.dispatch_id)
    const old = sessionIdOf(d1.dispatch_id)
    s.executors.setAlive(old, false)
    s.executors.failTakeover(old)
    const d2 = ok(await s.send('m-2', '@codex 再补')).dispatches[0]!
    await s.elapse()
    assert.equal(s.executors.calls.continue.length, 0)
    const call = s.executors.calls.start[1]!
    assert.equal(call.sessionId, sessionIdOf(d2.dispatch_id))
    assert.ok(call.prompt.includes('把 README 的安装段补全') && call.prompt.includes('@codex 先看看'), '换新会话按首派：目标 + 全部此前消息')
    const exec = s.f.store.get('executions', executionIdOf(d2.dispatch_id))
    assert.deepEqual([exec?.rotated_from_session_id, exec?.cold_start], [old, true])
  } finally { await s.f.close() }
})

test('F002 同步拒绝（额度）→ Dispatch failed(rate_limited)、operation failed，不写 ExecutionRef', async () => {
  const s = await setup()
  try {
    s.executors.reject('start', 'rate_limited')
    const d = ok(await s.send('m-1', '@codex 干活')).dispatches[0]!
    await s.elapse()
    const after = s.f.store.get('dispatches', d.dispatch_id)
    assert.deepEqual([after?.state, after?.failure_code], ['failed', 'rate_limited'])
    assert.equal(s.f.store.list('executions').length, 0)
    assert.deepEqual(s.f.store.list('operations').filter(o => o.kind === 'dispatch_start').map(o => [o.state, o.outcome]), [['failed', 'rate_limited']])
  } finally { await s.f.close() }
})

test('@ 两个成员：各建一个 Dispatch，窗口到期后各自 start，互不阻塞', async () => {
  const s = await setup()
  try {
    const r = ok(await s.send('m-1', '@codex @claude 各看一遍', [CODEX.comboRef, CLAUDE.comboRef]))
    assert.equal(r.dispatches.length, 2)
    assert.equal(r.message.mentions.length, 2)
    await s.elapse()
    assert.deepEqual(s.executors.calls.start.map(c => c.executorId).sort(), ['claude-code', 'codex'])
    assert.deepEqual(s.f.store.list('dispatches').map(d => d.state), ['submitted', 'submitted'])
  } finally { await s.f.close() }
})

test('已交付后撤销：状态转移天然幂等，返回当前状态（submitted），不作用于执行器', async () => {
  const s = await setup()
  try {
    const d = ok(await s.send('m-1', '@codex 干活')).dispatches[0]!
    await s.elapse()
    const r = await s.dispatch.cancelPendingStart(d.dispatch_id)
    assert.equal('state' in r ? r.state : r.code, 'submitted')
  } finally { await s.f.close() }
})

/** 让一次派工结算（模拟执行绑定把轮次结算为 completed → settled；T017 之前测试自己写）。 */
async function settle(s: Awaited<ReturnType<typeof setup>>, dispatchId: string): Promise<void> {
  const d = s.f.store.get('dispatches', dispatchId)!
  const e = s.f.store.get('executions', executionIdOf(dispatchId))!
  await s.f.store.put('executions', { ...e, observed_state: 'completed', ended_at: s.f.now() })
  await s.f.store.put('dispatches', { ...d, state: 'settled', settled_at: s.f.now() })
}

// ------------------------------------------------ 补测：变异存活项

const tickUntil = async (cond: () => boolean) => { for (let i = 0; i < 200 && !cond(); i++) await new Promise(r => setTimeout(r, 1)) }

test('重试一条早已受理的消息：即使该成员此刻有别的派工在飞，也原样返回当初的结果（不再做任何校验）（补测）', async () => {
  const s = await setup()
  try {
    const first = ok(await s.send('m-1', '@codex 先看看'))
    await s.elapse()
    await settle(s, first.dispatches[0]!.dispatch_id)
    ok(await s.send('m-2', '@codex 再补'))
    const retry = await s.send('m-1', '@codex 先看看')
    assert.ok(retry.ok, '不得被 m-2 的在飞判定拒绝')
    assert.equal(retry.ok && retry.message.message_id, first.message.message_id)
  } finally { await s.f.close() }
})

test('会话在本进程存活时直接 continue，不调 takeover（takeover 有副作用）（补测）', async () => {
  const s = await setup()
  try {
    const d1 = ok(await s.send('m-1', '@codex 先看看')).dispatches[0]!
    await s.elapse()
    await settle(s, d1.dispatch_id)
    ok(await s.send('m-2', '@codex 再补'))
    await s.elapse()
    assert.deepEqual(s.executors.calls.takeover, [])
    assert.equal(s.executors.calls.continue.length, 1)
  } finally { await s.f.close() }
})

test('选会话期间（W1a，队列外）用户撤销：W1b 复查后放弃交付，F002 不收到这一轮（补测）', async () => {
  const s = await setup()
  try {
    const d1 = ok(await s.send('m-1', '@codex 先看看')).dispatches[0]!
    await s.elapse()
    await settle(s, d1.dispatch_id)
    const d2 = ok(await s.send('m-2', '@codex 再补')).dispatches[0]!
    const release = s.executors.hold('sessionAlive')
    s.timers.fireAll()
    await tickUntil(() => s.executors.entered.sessionAlive > 0)
    const cancelled = await s.dispatch.cancelPendingStart(d2.dispatch_id)
    assert.equal('state' in cancelled ? cancelled.state : cancelled.code, 'cancelled')
    release()
    await s.dispatch.idle()
    assert.equal(s.executors.calls.continue.length, 0)
    assert.equal(s.f.store.get('dispatches', d2.dispatch_id)?.state, 'cancelled')
  } finally { await s.f.close() }
})

test('交付途中（W2，已 handing_off）撤销：不可撤销，返回当前状态；交付完成后为 submitted（补测）', async () => {
  const s = await setup()
  try {
    const d = ok(await s.send('m-1', '@codex 干活')).dispatches[0]!
    const release = s.executors.hold('start')
    s.timers.fireAll()
    await tickUntil(() => s.executors.entered.start > 0)
    const r = await s.dispatch.cancelPendingStart(d.dispatch_id)
    assert.equal('state' in r ? r.state : r.code, 'pending_start', '已交给执行器途中不可撤销')
    release()
    await s.dispatch.idle()
    assert.equal(s.f.store.get('dispatches', d.dispatch_id)?.state, 'submitted')
  } finally { await s.f.close() }
})

test('撤销时清掉启动窗口计时器（不留悬空定时器）（补测）', async () => {
  const s = await setup()
  try {
    const d = ok(await s.send('m-1', '@codex 干活')).dispatches[0]!
    assert.equal(s.timers.size, 1)
    await s.dispatch.cancelPendingStart(d.dispatch_id)
    assert.equal(s.timers.size, 0)
  } finally { await s.f.close() }
})

test('close()（插件卸载）清掉未到期的启动窗口：不会在存储关闭后触发交付', async () => {
  const s = await setup()
  try {
    ok(await s.send('m-1', '@codex 干活'))
    assert.equal(s.timers.size, 1)
    s.dispatch.close()
    assert.equal(s.timers.size, 0)
  } finally { await s.f.close() }
})

test('F008 D1 ④：执行器在 start 同步拒绝（unsupported，如 zcode 当前默认模型没有所选深度）→ start_rejected，failure_code 为 unsupported，不是 start_interrupted（#13）', async () => {
  const s = await setup()
  try {
    // 原因取 zcode 适配器的真实拒绝（D1 ②：组合 ref、请求深度、当前默认模型名三项），经 BUG-20261009001 落 failure_detail。
    const { effortRefusal } = await import('../../executor-zcode/src/failures.ts')
    const refusal = effortRefusal({ levels: ['enabled', 'disabled'], modelLabel: 'GLM-4.7' }, 'max', 'zcode//default/max')
    assert.ok(refusal !== undefined)
    s.executors.rejectWith('start', refusal.code, refusal.message)
    const r = ok(await s.send('m-1', '@codex 干活'))
    await s.elapse()
    const d = s.f.store.get('dispatches', r.dispatches[0]!.dispatch_id)
    assert.deepEqual([d?.state, d?.failure_code], ['failed', 'unsupported'])
    for (const part of ['zcode//default/max', '深度 max', 'GLM-4.7']) assert.ok(d?.failure_detail?.includes(part), `failure_detail 缺「${part}」：${String(d?.failure_detail)}`)
  } finally { await s.f.close() }
})

test('F008 FR-007 / AC-003：执行器不支持跨进程续接（takeover 抛 unsupported·resume）→ 换新会话、记 rotated_from_session_id 与 cold_start、按首派给全量上下文', async () => {
  const { ExecutorServiceError } = await import('@qiaozhi/orkest-contracts')
  const s = await setup()
  try {
    const d1 = ok(await s.send('m-1', '@codex 先看看')).dispatches[0]!
    await s.elapse()
    await settle(s, d1.dispatch_id)
    const old = sessionIdOf(d1.dispatch_id)
    s.executors.setAlive(old, false)
    s.executors.failTakeoverWith(old, new ExecutorServiceError({ code: 'unsupported', message: 'zcode 不支持接管续接', details: { executorId: 'zcode', capability: 'resume' } }))
    const d2 = ok(await s.send('m-2', '@codex 再补')).dispatches[0]!
    await s.elapse()
    assert.deepEqual(s.executors.calls.takeover, [old], '先尝试接管、被拒')
    assert.equal(s.executors.calls.continue.length, 0, '不在原会话续派')
    const call = s.executors.calls.start[1]!
    assert.equal(call.sessionId, sessionIdOf(d2.dispatch_id))
    assert.ok(call.prompt.includes('把 README 的安装段补全') && call.prompt.includes('@codex 先看看'), '按首派给全量上下文')
    const exec = s.f.store.get('executions', executionIdOf(d2.dispatch_id))
    assert.deepEqual([exec?.rotated_from_session_id, exec?.cold_start], [old, true])
    assert.equal(s.f.store.get('dispatches', d2.dispatch_id)?.state === 'failed', false, '换会话不是失败的执行')
  } finally { await s.f.close() }
})
