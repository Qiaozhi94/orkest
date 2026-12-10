/**
 * F044 T004（IR-001 / AC-001；design §4「IR-001」）——收件箱投影 `actionInbox` / `watchActionInbox`：
 * - 派生（纯函数 `actionInboxOf`）：强提醒 = 提醒派生去掉弱提醒、条目原样；审批 / 提问附件按 `dispatchId` 归入（同一 Room 两个成员各挂各的），
 *   找不到对应条目的审批不挂到别处；独立会话照常在列；
 * - 两本待答账本的 `onChange`：只在实际增删改时通知；
 * - 装配层流（`createCoreFacade().watchActionInbox`）：宿主的存储变化信号在这里是手动替身（`fire()`），因此首帧之后的推送若没有 `fire()`
 *   就只能来自账本——同一执行第二条审批、CLI 侧了结一条而另一条仍在时都要推（反例：只看 `core.changes()` 的流不推）；取消 / Core 关闭即结束（#25）；
 * - Remote 门面（构建产物 `lib/index.js`）：未就绪 / 启动失败时一元返回拒绝、流打开即抛，且碰不到 Core；就绪后透传 `signal`。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'

import type { ApprovalSubject, ExecutorEvent, InputQuestion } from '@qiaozhi/orkest-contracts'

import { actionInboxOf } from '../src/action-inbox.ts'
import type { ActionInboxEntry } from '../src/action-inbox.ts'
import { ApprovalLedger } from '../src/approval-ledger.ts'
import type { ApprovalBatchItem } from '../src/approval-types.ts'
import type { AttentionView } from '../src/attention-service.ts'
import { CoreGate } from '../src/gate.ts'
import { InputLedger } from '../src/input-answer.ts'
import type { PendingInput } from '../src/input-answer.ts'
import { createCoreFacade } from '../src/wiring.ts'
import { coreFixture } from './support/core.ts'
import { FakeExecutors } from './support/fake-executors.ts'
import { fakeScratch } from './support/fake-scratch.ts'

const LIB = new URL('../lib/index.js', import.meta.url)
const T = '2026-09-23T10:00:00.000Z'
const bash = (callId: string): ApprovalSubject => ({ tool: 'Bash', call_id: callId, command: `npm run ${callId}`, cwd: '/repo', cwd_source: 'reported' })
const QUESTIONS: InputQuestion[] = [{ id: '用哪种缓存？', question: '用哪种缓存？', multiSelect: false, options: [{ id: 'lru', label: 'LRU' }] }]

// ---------------------------------------------------------------- 派生（纯函数）

const view = (code: AttentionView['code'], dispatchId: string, roomId: string, extra: Partial<AttentionView> = {}): AttentionView =>
  ({ code, sourceKey: `${code}:${dispatchId}`, at: T, roomId, ref: { kind: 'dispatch', id: dispatchId }, summary: `${dispatchId} ${code}`, ...extra })
const item = (executionId: string, requestId: string, dispatchId: string, roomId: string, extra: Partial<ApprovalBatchItem> = {}): ApprovalBatchItem =>
  ({ executionId, sessionId: `s-${executionId}`, requestId, dispatchId, roomId, subject: bash(requestId), combo: { combo_ref: `combo-${dispatchId}` }, ...extra })
const input = (executionId: string, requestId: string, dispatchId: string | undefined, extra: Partial<PendingInput> = {}): PendingInput =>
  ({ executionId, sessionId: `s-${executionId}`, requestId, receivedAt: T, ...(dispatchId === undefined ? {} : { dispatchId }), ...extra })
const requestsOf = (e: ActionInboxEntry | undefined): string[] => (e?.approvals ?? []).map(a => `${a.executionId}/${a.requestId}`).sort()
const entryOf = (entries: readonly ActionInboxEntry[], dispatchId: string, code = 'waiting_approval') => entries.find(e => e.code === code && e.ref.id === dispatchId)

test('派生：同一 Room 两个成员同时等审批——按 dispatchId 各挂各的，不按 roomId 串到对方；字段与 ApprovalBatchItem 同名', () => {
  const views = [view('waiting_approval', 'dA', 'r1', { taskId: 't1', taskTitle: '任务甲' }), view('waiting_approval', 'dB', 'r1', { taskId: 't1', taskTitle: '任务甲' })]
  const approvals = [item('eA', '1', 'dA', 'r1', { askReason: 'red_line', redLineId: 'publish', redLineLabel: '发布' }), item('eB', '1', 'dB', 'r1'), item('eA', '2', 'dA', 'r1')]
  const out = actionInboxOf(views, approvals, [])
  assert.deepEqual(requestsOf(entryOf(out, 'dA')), ['eA/1', 'eA/2'])
  assert.deepEqual(requestsOf(entryOf(out, 'dB')), ['eB/1'])
  assert.deepEqual(entryOf(out, 'dA')?.approvals?.[0], {
    executionId: 'eA', requestId: '1', dispatchId: 'dA', subject: bash('1'), askReason: 'red_line', redLineId: 'publish', redLineLabel: '发布', combo: { combo_ref: 'combo-dA' },
  }, '只取 IR-001 的字段（不带 sessionId / roomId / taskId），缺省字段不写键')
  assert.equal('askReason' in entryOf(out, 'dB')!.approvals![0]!, false)
})

test('派生：找不到对应条目的审批不挂到别的条目上（同 Room 也不猜归属）；没有审批的 waiting_approval 带空数组', () => {
  const out = actionInboxOf([view('waiting_approval', 'dA', 'r1')], [item('eOld', '1', 'dOld', 'r1')], [])
  assert.deepEqual(out.map(e => e.approvals), [[]])
})

test('派生：弱提醒不列；其余条目原样（不改序、不改字段），只有 waiting_approval / waiting_input 带附件', () => {
  const views = [
    view('waiting_approval', 'dA', 'r1'), view('waiting_input', 'dC', 'r2'), view('failed', 'dD', 'r3'),
    view('member_done_discussion', 'dE', 'r4', { weak: true }), view('recommendation_pending', 'dF', 'r5'),
  ]
  const out = actionInboxOf(views, [], [])
  assert.deepEqual(out.map(e => e.sourceKey), ['waiting_approval:dA', 'waiting_input:dC', 'failed:dD', 'recommendation_pending:dF'])
  for (const e of out) {
    const { approvals: _a, inputs: _i, ...rest } = e
    assert.deepEqual(rest, views.find(v => v.sourceKey === e.sourceKey))
  }
  assert.deepEqual(out.map(e => [Object.hasOwn(e, 'approvals'), Object.hasOwn(e, 'inputs')]), [[true, false], [false, true], [false, false], [false, false]])
})

test('派生：独立会话（无任务）的待批准照常在列，带会话标题、没有 taskId', () => {
  const out = actionInboxOf([view('waiting_approval', 'dS', 'rS', { roomTitle: '随手问问' })], [item('eS', '1', 'dS', 'rS')], [])
  assert.equal(out.length, 1)
  assert.deepEqual([out[0]!.taskId, out[0]!.roomTitle, requestsOf(out[0])], [undefined, '随手问问', ['eS/1']])
})

test('派生：待作答按 dispatchId 附题目（questionsJson 是 InputQuestion[] 的 JSON）；没有派工归属的提问不挂', () => {
  const out = actionInboxOf(
    [view('waiting_input', 'dC', 'r2'), view('waiting_input', 'dX', 'r3')],
    [],
    [input('eC', 'q1', 'dC', { prompt: '用哪种缓存？', questions: QUESTIONS, origin: '子 agent：探索' }), input('eX', 'q1', undefined, { prompt: '无归属' })],
  )
  assert.deepEqual(entryOf(out, 'dC', 'waiting_input')?.inputs, [{ executionId: 'eC', requestId: 'q1', message: '用哪种缓存？', questionsJson: JSON.stringify(QUESTIONS), origin: '子 agent：探索', answerable: true }])
  assert.deepEqual(entryOf(out, 'dX', 'waiting_input')?.inputs, [])
})

// ---------------------------------------------------------------- 账本变化通知

test('ApprovalLedger.onChange：登记 / 判定原因 / 移除 / 了结 / 作废各通知一次；重投、空操作不通知；退订后不再通知', () => {
  const ledger = new ApprovalLedger()
  let n = 0
  const off = ledger.onChange(() => { n += 1 })
  const p = { executionId: 'e1', dispatchId: 'd1', sessionId: 's1', requestId: '1', receivedAt: T, subject: bash('c1') }
  ledger.add(p); assert.equal(n, 1)
  ledger.add({ ...p, receivedAt: '2030-01-01T00:00:00.000Z' }); assert.equal(n, 1, '重投不改写、不通知')
  ledger.add({ ...p, requestId: '2', subject: bash('c2') }); assert.equal(n, 2, '同一执行第二条也通知')
  ledger.markAsk('e1', '1', { reason: 'no_rule' }); assert.equal(n, 3)
  ledger.markAsk('e1', 'nope', { reason: 'no_rule' }); ledger.remove('e1', 'nope'); ledger.settleCall('e1', 'c-none'); ledger.clear('e-none')
  assert.equal(n, 3, '空操作不通知')
  ledger.settleCall('e1', 'c1'); assert.equal(n, 4, 'CLI 侧了结一条')
  assert.deepEqual(ledger.list().map(x => x.requestId), ['2'], '另一条仍在')
  ledger.clear('e1'); assert.equal(n, 5)
  off()
  ledger.add(p); assert.equal(n, 5, '退订后不再通知')
})

test('InputLedger.onChange 与 list：登记 / 移除 / 作废通知；重投与空操作不通知；监听器抛错不影响账本写入', () => {
  const ledger = new InputLedger()
  let n = 0
  ledger.onChange(() => { throw new Error('坏监听器') })
  ledger.onChange(() => { n += 1 })
  const original = console.error
  console.error = () => undefined
  try {
    ledger.add(input('e1', 'q1', 'd1')); ledger.add(input('e1', 'q1', 'd1', { prompt: '重投' }))
    assert.equal(n, 1)
    assert.equal(ledger.list()[0]?.prompt, undefined, '重投不改写先到的那条')
    ledger.add(input('e2', 'q1', 'd2')); ledger.remove('e2', 'q-none'); ledger.clear('e-none')
    assert.equal(n, 2)
    ledger.remove('e2', 'q1'); ledger.clear('e1')
    assert.deepEqual([n, ledger.list()], [4, []])
  } finally { console.error = original }
})

// ---------------------------------------------------------------- 装配层的流（真实 DispatchService / 绑定 / 投影，存储变化信号是手动替身）

async function facade() {
  const f = await coreFixture()
  const executors = new FakeExecutors()
  for (const id of ['codex', 'claude-code']) executors.setCapabilities(id, { approvals: true, approvals_active: true })
  const orig = executors.local.bind(executors)
  executors.local = async () => { const r = await orig(); return { ...r, adapters: r.adapters.map(a => ({ ...a, availableModels: ['m1'] })) } }
  const listeners = new Set<() => void>()
  const core = await createCoreFacade({
    store: f.store, operations: f.operations, executors, runtimes: executors, readSessionEvents: executors.readSessionEvents,
    subscribeChanges: l => { listeners.add(l); return () => { listeners.delete(l) } }, fallbackWorkspace: '/repo', scratch: fakeScratch(), now: f.now, startWindowMs: 1,
  })
  const fire = () => { for (const l of listeners) l() }
  return { f, executors, core, fire, close: async () => { await core.close(); await f.close() } }
}
type Facade = Awaited<ReturnType<typeof facade>>

async function until(check: () => boolean, label: string, ms = 3000): Promise<void> {
  for (let i = 0; i < ms / 5; i++) { if (check()) return; await new Promise(r => setTimeout(r, 5)) }
  throw new Error(`等待超时：${label}`)
}

/** 同一 Room 派两位成员（Codex、Claude Code），等两次交付。 */
async function twoMembers(x: Facade) {
  const combos = await x.core.combos()
  const refs = ['codex', 'claude-code'].map(id => combos.find(c => c.executorId === id)!.comboRef)
  const { room } = await x.core.tasks.createTask({ goal: '缓存层', idempotencyKey: 'k' })
  const r = await x.core.dispatch.send({ roomId: room.room_id, clientMessageId: 'm', body: '@两位', mentions: refs.map(comboRef => ({ comboRef })), mode: 'implement' })
  assert.ok(r.ok, JSON.stringify(r))
  assert.equal(r.dispatches.length, 2)
  const execOf = (dispatchId: string) => x.f.store.list('executions').find(e => e.dispatch_id === dispatchId)
  await until(() => r.dispatches.every(d => execOf(d.dispatch_id) !== undefined), '两次交付')
  return r.dispatches.map(d => { const e = execOf(d.dispatch_id)!; return { dispatchId: d.dispatch_id, executionId: e.execution_id, sessionId: e.executor_session_id } })
}

const stamp = { at: 1_790_000_000_000, elapsedMs: 0 }
const ask = (sessionId: string, requestId: string, callId: string): ExecutorEvent =>
  ({ kind: 'approval_request', requestId, approvalKind: 'command_execution', detail: {}, subject: bash(callId), ...stamp })

function collect(stream: AsyncIterable<readonly ActionInboxEntry[]>) {
  const frames: (readonly ActionInboxEntry[])[] = []
  let ended = false
  const done = (async () => { for await (const frame of stream) frames.push(frame); ended = true })()
  return { frames, done, get ended() { return ended } }
}

test('流：先推当前值；同一 Room 两个成员各挂各的；同一执行第二条审批、CLI 侧了结一条而另一条仍在——存储信号不动也推（账本变化）', async () => {
  const x = await facade()
  const ac = new AbortController()
  try {
    const [a, b] = await twoMembers(x)
    const s = collect(x.core.watchActionInbox(ac.signal))
    await until(() => s.frames.length >= 1, '首帧')
    assert.deepEqual(s.frames[0], x.core.actionInbox(), '首帧 = 一元查询')

    x.executors.emit(a!.sessionId, ask(a!.sessionId, 'rA1', 'cA1'))
    x.executors.emit(b!.sessionId, ask(b!.sessionId, 'rB1', 'cB1'))
    await until(() => x.f.store.list('executions').filter(e => e.observed_state === 'waiting_approval').length === 2, '两位都在等审批')
    x.fire() // 生产里存储写入会发这个信号
    const both = (f: readonly ActionInboxEntry[]) => requestsOf(entryOf(f, a!.dispatchId)).length === 1 && requestsOf(entryOf(f, b!.dispatchId)).length === 1
    await until(() => s.frames.some(both), '两位各一条')
    const frame = s.frames.find(both)!
    assert.deepEqual([requestsOf(entryOf(frame, a!.dispatchId)), requestsOf(entryOf(frame, b!.dispatchId))], [[`${a!.executionId}/rA1`], [`${b!.executionId}/rB1`]])
    const preview = await x.core.dispatch.previewApprovalBatch({ all: true })
    assert.ok(preview.ok)
    assert.deepEqual(frame.flatMap(e => e.approvals ?? []).map(p => `${p.executionId}/${p.requestId}`).sort(), preview.items.map(i => `${i.executionId}/${i.requestId}`).sort(), '与批量预览同一来源')

    // 反例对照：只看存储信号的 changes() 在下面两步里一帧都不出。
    const storeOnly = x.core.changes()[Symbol.asyncIterator]()
    await storeOnly.next()
    const storeNext = storeOnly.next()

    let from = s.frames.length
    x.executors.emit(a!.sessionId, ask(a!.sessionId, 'rA2', 'cA2'))
    await until(() => s.frames.slice(from).some(f => requestsOf(entryOf(f, a!.dispatchId)).length === 2), '同一执行第二条审批')
    assert.equal(x.f.store.list('executions').find(e => e.execution_id === a!.executionId)?.observed_state, 'waiting_approval', '执行状态不变')
    assert.deepEqual(requestsOf(entryOf(s.frames.at(-1)!, b!.dispatchId)), [`${b!.executionId}/rB1`], '成员 B 不受影响')

    from = s.frames.length
    x.executors.emit(a!.sessionId, { kind: 'tool_result', callId: 'cA1', output: 'ok', status: 'completed', ...stamp })
    await until(() => s.frames.slice(from).some(f => requestsOf(entryOf(f, a!.dispatchId)).length === 1), 'CLI 侧了结 rA1')
    assert.deepEqual(requestsOf(entryOf(s.frames.at(-1)!, a!.dispatchId)), [`${a!.executionId}/rA2`], '另一条仍在')

    const r = await Promise.race([storeNext, new Promise<'none'>(resolve => { setTimeout(() => { resolve('none') }, 150) })])
    assert.equal(r, 'none', '只看存储信号就不会推送这两次变化')
    await storeOnly.return?.()
  } finally { ac.abort(); await x.close() }
})

test('流：取消即结束且之后不再推送；Core 关闭也结束（#25）', async () => {
  const x = await facade()
  try {
    const [a] = await twoMembers(x)
    const ac = new AbortController()
    const s = collect(x.core.watchActionInbox(ac.signal))
    await until(() => s.frames.length >= 1, '首帧')
    ac.abort()
    await until(() => s.ended, '取消后结束', 500)
    const count = s.frames.length
    x.executors.emit(a!.sessionId, ask(a!.sessionId, 'rA1', 'cA1'))
    x.fire()
    await new Promise(r => setTimeout(r, 150))
    assert.equal(s.frames.length, count, '取消后不再推送')

    const t = collect(x.core.watchActionInbox(new AbortController().signal))
    await until(() => t.frames.length >= 1, '第二条流首帧')
    await x.core.close()
    await until(() => t.ended, 'Core 关闭后结束', 500)
  } finally { await x.close() }
})

// ---------------------------------------------------------------- Remote 门面（门控）

type InboxRemote = {
  actionInbox(this: unknown, input: Record<string, never>): Promise<unknown>
  watchActionInbox(this: unknown, input: Record<string, never>, signal?: AbortSignal): AsyncIterable<unknown>
}

async function remoteProto(): Promise<InboxRemote> {
  assert.ok(existsSync(LIB), 'core-service 未构建：先 pnpm --filter @qiaozhi/orkest-core-service build')
  const lib = await import(LIB.href) as { OrkestProjectionRemote: { prototype: InboxRemote } }
  return lib.OrkestProjectionRemote.prototype
}

/** 记录调用的 Core 替身：门控拒绝时它一次都不该被碰到。 */
function spyCore() {
  const calls: string[] = []
  let seenSignal: AbortSignal | undefined
  const core = {
    actionInbox: () => { calls.push('actionInbox'); return [] },
    async *watchActionInbox(signal?: AbortSignal) { calls.push('watchActionInbox'); seenSignal = signal; yield [] },
  }
  return { core, calls, signal: () => seenSignal }
}

test('Remote 门控：未就绪 / 启动失败时一元返回拒绝、流打开即抛且不启动；就绪后转给 Core 并透传 signal', async () => {
  const proto = await remoteProto()
  for (const [label, setup, code] of [
    ['未就绪', (_g: CoreGate) => undefined, 'not_ready'],
    ['启动失败', (g: CoreGate) => { g.fail({ ok: false, code: 'start_failed', message: '启动失败：测试' }) }, 'start_failed'],
    ['关停后', (g: CoreGate) => { g.close() }, 'not_ready'],
  ] as const) {
    const gate = new CoreGate()
    setup(gate)
    const spy = spyCore()
    const self = { gate }
    assert.deepEqual(await proto.actionInbox.call(self, {}).then(r => (r as { code?: string }).code), code, `${label}：actionInbox 结构化拒绝`)
    const it = proto.watchActionInbox.call(self, {}, new AbortController().signal)[Symbol.asyncIterator]()
    await assert.rejects(it.next(), (e: Error) => new RegExp(`^\\[${code}\\]`).test(e.message), `${label}：流打开即抛 [${code}]`)
    assert.deepEqual(spy.calls, [], `${label}：碰不到 Core`)
  }
  const gate = new CoreGate()
  const spy = spyCore()
  gate.open(spy.core as never)
  assert.deepEqual(await proto.actionInbox.call({ gate }, {}), [])
  const ac = new AbortController()
  for await (const frame of proto.watchActionInbox.call({ gate }, {}, ac.signal)) assert.deepEqual(frame, [])
  assert.deepEqual(spy.calls, ['actionInbox', 'watchActionInbox'])
  assert.equal(spy.signal(), ac.signal, '取消信号原样交给 Core 的流（#25）')
})
