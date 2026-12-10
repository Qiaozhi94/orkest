/**
 * F005 T021 — 启动顺序（`startDispatch`，design §4「钩子的触发点与时序」、DQ-023，DOC-073 / 083）：
 * 登记宿主工具 → dispatch.start()（对账）→ 清理残留 pending 协调调用 → 注册监听器 → replayHooks → 排期扫描。
 *
 * 三条回归各锁一段顺序：
 * - 登记在对账之前：对账经 takeover 拉起的进程要带上 handoff（Claude 续派不重新拉起，错过就一直没有）；
 * - 监听器在补发之前：「写完终态即崩溃」的派工在重启后补落推荐；
 * - 清理在补发之前：补发新建、仍在进行的协调调用不被误判为残留。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { executionIdOf, handoffSuggestionIdOf } from '@qiaozhi/orkest-core-domain'

import { DispatchService, TaskService, startDispatch } from '../src/logic.ts'
import type { ComboFact, NativeCarrier } from '../src/logic.ts'
import { coreFixture } from './support/core.ts'
import type { CoreFixture } from './support/core.ts'
import { CLAUDE, CODEX, DEFAULT_FACTS } from './support/dispatch-harness.ts'
import { FakeExecutors, ManualTimers } from './support/fake-executors.ts'
import { fakeScratch } from './support/fake-scratch.ts'

const COMBOS = new Map([[CODEX.comboRef, CODEX], [CLAUDE.comboRef, CLAUDE]])

async function boot(f: CoreFixture, executors: FakeExecutors, facts: readonly ComboFact[] = DEFAULT_FACTS, llm?: NativeCarrier) {
  const timers = new ManualTimers()
  const comboFacts = async () => facts
  const dispatch = new DispatchService({
    ...f, executors, timers, fallbackWorkspace: '/repo', scratch: fakeScratch(), resolveCombo: ref => COMBOS.get(ref), resubscribeDelayMs: 1,
    readSessionEvents: executors.readSessionEvents, runtimes: executors, comboFacts, adapterWaitMs: 500,
  })
  const started = await startDispatch(dispatch, f, { comboFacts, timers, executors, ...(llm === undefined ? {} : { llm }) })
  return { dispatch, started, timers, stop: () => { started.stop(); dispatch.close() } }
}

/** 第一次启动：派一次 codex 并交付，返回派工与会话。 */
async function deliverOnce(f: CoreFixture, executors: FakeExecutors) {
  const b = await boot(f, executors)
  const { room } = await new TaskService(f).createTask({ goal: 'g', idempotencyKey: 'k' })
  const sent = await b.dispatch.send({ roomId: room.room_id, clientMessageId: 'm', body: '@codex', mentions: [{ comboRef: CODEX.comboRef }], mode: 'implement' })
  assert.ok(sent.ok)
  b.timers.fireAll()
  await b.dispatch.idle()
  const d = sent.dispatches[0]!
  const exe = executionIdOf(d.dispatch_id)
  return { ...b, room, d, exe, session: f.store.get('executions', exe)!.executor_session_id }
}

test('登记在对账之前：重启对账经 takeover 拉起的进程时，handoff 已在执行器服务上登记（DOC-083）', async () => {
  const f = await coreFixture()
  const executors = new FakeExecutors()
  try {
    const first = await deliverOnce(f, executors)
    first.stop()
    executors.setAlive(first.session, false)
    const seen: boolean[] = []
    const takeover = executors.takeover.bind(executors)
    executors.takeover = async id => { seen.push(executors.hostToolRegistration !== null); return takeover(id) }
    executors.setHostTools(null)
    const again = await boot(await f.reopen(), executors)
    again.stop()
    assert.ok(seen.length > 0, '对账确实调了 takeover')
    assert.ok(seen.every(Boolean), 'takeover 时宿主工具已登记')
  } finally { await f.close().catch(() => undefined) }
})

test('监听器在补发之前：写完 settled 即崩溃（没来得及落推荐）→ 重启后补落', async () => {
  const f = await coreFixture()
  const executors = new FakeExecutors()
  try {
    const first = await deliverOnce(f, executors)
    first.stop() // 关掉第一次启动的监听器：之后的结算「没人接」，等同写完终态就崩溃
    await f.store.put('handoff_suggestions', {
      id: handoffSuggestionIdOf(first.exe, 1), dispatch_id: first.d.dispatch_id, execution_id: first.exe, call_seq: 1,
      args: { action: 'next_member', instruction: '给下一位成员的信息', combo_ref: CLAUDE.comboRef, mode: 'verify', reason: 'r' }, verdict: 'accepted', reasons: [], observed_via: 'callback', created_at: f.now(),
    })
    const d = f.store.get('dispatches', first.d.dispatch_id)!
    await f.store.put('dispatches', { ...d, state: 'settled', settled_at: f.now() })
    await f.store.put('executions', { ...f.store.get('executions', first.exe)!, observed_state: 'completed', ended_at: f.now() })
    const reopened = await f.reopen()
    const again = await boot(reopened, executors)
    await again.dispatch.idle()
    again.stop()
    assert.equal(reopened.store.list('dispatches').filter(x => x.parent_dispatch_id === first.d.dispatch_id && x.state === 'proposed').length, 1)
  } finally { await f.close().catch(() => undefined) }
})

test('清理在补发之前：补发触发的协调调用（④）进行中时仍是 pending，不被当作重启残留', async () => {
  const f = await coreFixture()
  const executors = new FakeExecutors()
  const exhausted: readonly ComboFact[] = [DEFAULT_FACTS[0]!, { ...DEFAULT_FACTS[1]!, windows: [{ label: '5h', usedPercent: 100, resetsAt: 1 }] }]
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const route = { provider: 'deepseek', model: 'v4' }
  const llm: NativeCarrier = { routes: async () => ({ routes: [route], unlisted: [] }), defaultRoute: async () => route, recommend: async () => { await gate; return { toolArgs: { action: 'done', reason: 'r' } } } }
  try {
    const first = await deliverOnce(f, executors)
    first.stop()
    await f.store.put('handoff_suggestions', {
      id: handoffSuggestionIdOf(first.exe, 1), dispatch_id: first.d.dispatch_id, execution_id: first.exe, call_seq: 1,
      args: { action: 'next_member', instruction: '给下一位成员的信息', combo_ref: CLAUDE.comboRef, mode: 'implement', reason: 'r' }, verdict: 'rejected', reasons: [{ code: 'quota_exhausted', text: '额度已不足' }], observed_via: 'callback', created_at: f.now(),
    })
    await f.store.put('dispatches', { ...f.store.get('dispatches', first.d.dispatch_id)!, state: 'settled', settled_at: f.now() })
    await f.store.put('executions', { ...f.store.get('executions', first.exe)!, observed_state: 'completed', ended_at: f.now() })
    const reopened = await f.reopen()
    const again = await boot(reopened, executors, exhausted, llm)
    for (let i = 0; i < 100 && reopened.store.list('coordinator_calls').length === 0; i++) await new Promise(res => setTimeout(res, 2))
    assert.deepEqual(reopened.store.list('coordinator_calls').map(c => c.outcome), ['pending'])
    release()
    await again.dispatch.idle()
    assert.deepEqual(reopened.store.list('coordinator_calls').map(c => c.outcome), ['no_next_step'])
    again.stop()
  } finally { release(); await f.close().catch(() => undefined) }
})

test('启动时把重启残留的 pending 协调调用落为 failed(interrupted)', async () => {
  const f = await coreFixture()
  const executors = new FakeExecutors()
  try {
    const first = await deliverOnce(f, executors)
    first.stop()
    await f.store.put('coordinator_calls', {
      id: 'cc_left', room_id: first.room.room_id, trigger: 'user_asked', initiated_by: 'user', carrier_combo_ref: 'dsh-native//default/', collab_meta_snapshot_id: 'cms_x',
      suggestion_ids: [], input_fields: ['system_prompt'], outcome: 'pending', created_at: f.now(),
    })
    const reopened = await f.reopen()
    const again = await boot(reopened, executors)
    again.stop()
    assert.deepEqual([reopened.store.get('coordinator_calls', 'cc_left')?.outcome, reopened.store.get('coordinator_calls', 'cc_left')?.failure_reason], ['failed', 'interrupted'])
  } finally { await f.close().catch(() => undefined) }
})
