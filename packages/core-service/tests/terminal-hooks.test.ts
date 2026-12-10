/**
 * F005 T016 / IR-006 / NFR-002 — 派工的终态 / 提交钩子与就绪后补发扫描（design §4「钩子的触发点与时序」、DQ-023，DOC-052 / 061 / 062 / 066 / 073）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { recommendationDispatchIdOf } from '@qiaozhi/orkest-core-domain'
import type { Dispatch } from '@qiaozhi/orkest-core-domain'

import { DispatchHooks } from '../src/logic.ts'
import type { DispatchService, ProposeInput } from '../src/logic.ts'
import { guardHookWrites } from '../src/hook-scope.ts'
import { createCoreFacade } from '../src/wiring.ts'
import { coreFixture } from './support/core.ts'
import { FakeExecutors } from './support/fake-executors.ts'
import { CLAUDE, CODEX, dispatchHarness } from './support/dispatch-harness.ts'
import { answered, delivered, executionOf, reload, sendMode } from './support/mode-harness.ts'
import { fakeScratch } from './support/fake-scratch.ts'

type H = Awaited<ReturnType<typeof dispatchHarness>>

function recording(dispatch: DispatchService): { terminal: Dispatch[]; submitted: Dispatch[] } {
  const seen = { terminal: [] as Dispatch[], submitted: [] as Dispatch[] }
  dispatch.onTerminal(d => { seen.terminal.push(d) })
  dispatch.onSubmitted(d => { seen.submitted.push(d) })
  return seen
}

const proposal = (h: H, sourceId: string, parent?: string): ProposeInput => ({
  roomId: h.room.room_id, origin: 'member_recommended', sourceId, comboRef: CLAUDE.comboRef, mode: 'implement', instruction: '接着做',
  recommendation: { source: 'member', suggestion_id: sourceId, action: 'next_member', rule: 'member_handoff', reason: 'r' },
  ...(parent === undefined ? {} : { parentDispatchId: parent }),
})

test('⑧ 每条终态路径各通知一次：结算 / 撤销 / 交付前装配失败 / F002 同步拒绝 / 放弃 unknown 执行；提交通知 onSubmitted', async () => {
  const h = await dispatchHarness()
  try {
    const seen = recording(h.dispatch)
    const settled = await answered(h, 'm-1', 'implement', '好了。')
    const cancelled = await sendMode(h, 'm-2', 'discuss')
    await h.dispatch.cancelPendingStart(cancelled.dispatch_id)
    // F033：返工 / 规划不再新派；装配失败改用检视一条不存在的派工，同步拒绝改用实现。
    const assemblyFailed = await delivered(h, 'm-3', 'verify', [CLAUDE.comboRef], { subjectDispatchId: 'dsp_nope' })
    h.executors.reject('start', 'rate_limited')
    const rejected = await delivered(h, 'm-4', 'implement', [CLAUDE.comboRef])
    const toAbandon = await delivered(h, 'm-5', 'implement', [CLAUDE.comboRef])
    const exec = executionOf(h, toAbandon.dispatch_id)!
    await h.f.store.put('executions', { ...exec, observed_state: 'unknown' })
    await h.dispatch.abandon(exec.execution_id)
    await h.dispatch.idle()
    const byId = (id: string) => seen.terminal.filter(d => d.dispatch_id === id).length
    assert.equal(reload(h, assemblyFailed.dispatch_id).failure_code, 'missing_source')
    assert.equal(reload(h, rejected.dispatch_id).failure_code, 'rate_limited')
    for (const d of [settled, cancelled, assemblyFailed, rejected, toAbandon]) assert.equal(byId(d.dispatch_id), 1, `${d.dispatch_id} 通知一次`)
    assert.ok(seen.submitted.some(d => d.dispatch_id === settled.dispatch_id && d.state === 'submitted'))
  } finally { await h.f.close() }
})

test('⑧ proposed → cancelled（拒绝 / 过期）不通知 onTerminal——推荐从未运行', async () => {
  const h = await dispatchHarness()
  try {
    const seen = recording(h.dispatch)
    const a = await h.dispatch.propose(proposal(h, 'hs-a')) as Dispatch
    const b = await h.dispatch.propose(proposal(h, 'hs-b')) as Dispatch
    await h.dispatch.closeRecommendation(a.dispatch_id, 'reject')
    await h.dispatch.closeRecommendation(b.dispatch_id, 'expire')
    await h.dispatch.idle()
    assert.deepEqual([reload(h, a.dispatch_id).recommendation_outcome, reload(h, b.dispatch_id).recommendation_outcome], ['rejected', 'expired'])
    assert.equal(seen.terminal.length, 0)
  } finally { await h.f.close() }
})

test('⑧ 监听器里调用 propose（再入串行队列）不死锁：结算 → 通知 → 落推荐', async () => {
  const h = await dispatchHarness()
  try {
    h.dispatch.onTerminal(async d => { if (d.state === 'settled') await h.dispatch.propose(proposal(h, `hs-${d.dispatch_id}`, d.dispatch_id)) })
    const impl = await answered(h, 'm-1', 'implement', '好了。')
    await h.dispatch.idle()
    const rec = h.f.store.get('dispatches', recommendationDispatchIdOf('member_recommended', `hs-${impl.dispatch_id}`))
    assert.equal(rec?.state, 'proposed')
  } finally { await h.f.close() }
})

test('⑧ 写完 settled 即崩溃（通知没发出）→ 重启就绪后补发扫描补落推荐，重跑不重复', async () => {
  const h = await dispatchHarness()
  try {
    const impl = await answered(h, 'm-1', 'implement', '好了。')
    const { f, dispatch } = await h.restart()
    try {
      let calls = 0
      dispatch.onTerminal(async d => { if (d.dispatch_id === impl.dispatch_id) { calls += 1; await dispatch.propose(proposal(h, 'hs-replay', d.dispatch_id)) } })
      const first = await dispatch.replayHooks()
      await dispatch.idle()
      await dispatch.replayHooks()
      await dispatch.idle()
      assert.ok(first.replayed >= 1)
      assert.equal(calls, 2, '每次扫描都重跑一次')
      const recs = f.store.list('dispatches').filter(d => d.parent_dispatch_id === impl.dispatch_id)
      assert.equal(recs.length, 1, '确定性 id：重跑命中同一条，不重复落')
    } finally { await f.close() }
  } finally { await h.f.close().catch(() => undefined) }
})

test('⑧ 推荐已被拒绝后重启：补发扫描不把它改回 proposed（DOC-062）', async () => {
  const h = await dispatchHarness()
  try {
    const impl = await answered(h, 'm-1', 'implement', '好了。')
    const rec = await h.dispatch.propose(proposal(h, 'hs-x', impl.dispatch_id)) as Dispatch
    await h.dispatch.closeRecommendation(rec.dispatch_id, 'reject')
    const { f, dispatch } = await h.restart()
    try {
      const replayed: string[] = []
      dispatch.onTerminal(async d => { replayed.push(d.dispatch_id); if (d.dispatch_id === impl.dispatch_id) await dispatch.propose(proposal(h, 'hs-x', d.dispatch_id)) })
      await dispatch.replayHooks()
      await dispatch.idle()
      assert.deepEqual([f.store.get('dispatches', rec.dispatch_id)?.state, f.store.get('dispatches', rec.dispatch_id)?.recommendation_outcome], ['cancelled', 'rejected'])
      assert.equal(replayed.includes(rec.dispatch_id), false, '已拒绝的推荐不补发终态通知（与运行期 proposed → cancelled 不通知一致）')
    } finally { await f.close() }
  } finally { await h.f.close().catch(() => undefined) }
})

test('⑧ 写完 submitted 即崩溃 → 就绪后补做应过期的推荐；Task 关闭（没有新提交）时推荐不被过期，与运行期一致（DOC-061）', async () => {
  const h = await dispatchHarness()
  try {
    const stale = await h.dispatch.propose(proposal(h, 'hs-stale')) as Dispatch
    h.f.tick()
    await delivered(h, 'm-1', 'discuss', [CODEX.comboRef])
    const { f, dispatch } = await h.restart()
    try {
      const out = await dispatch.replayHooks()
      assert.equal(out.expired, 1)
      assert.equal(f.store.get('dispatches', stale.dispatch_id)?.recommendation_outcome, 'expired')
    } finally { await f.close() }
  } finally { await h.f.close().catch(() => undefined) }

  const h2 = await dispatchHarness()
  try {
    const kept = await h2.dispatch.propose(proposal(h2, 'hs-kept')) as Dispatch
    await h2.f.store.put('tasks', { ...h2.task, lifecycle: 'closed', closed_at: h2.f.now() })
    const out = await h2.dispatch.replayHooks()
    assert.equal(out.expired, 0)
    assert.equal(reload(h2, kept.dispatch_id).state, 'proposed')
  } finally { await h2.f.close() }
})

test('⑧ 结构断言（F005-CODE-017 细化到调用点）：每个 transitionDispatch 调用逐一配对——落终态的紧跟 hooks?.terminal、handed_off 紧跟 hooks?.submitted；豁免细化到「文件 + 事件」', () => {
  const dir = fileURLToPath(new URL('../src/', import.meta.url))
  /** 豁免：只对这一处调用、这一种事件，写明理由。新增调用点不在表里就必须配对。 */
  const EXEMPT: Record<string, string> = {
    'dispatch.ts|cancel': '撤销只做可行性判断（结果不写回）；写入经 endUndelivered',
    'reconcile.ts|handed_off': '对账期间不通知（就绪前丢弃），由 replayHooks 补发；send 中途崩溃直接以 failed 新建的派工不经状态机，同样由 replayHooks 兜住',
  }
  const WINDOW = 8
  let paired = 0
  let exempted = 0
  let total = 0
  for (const f of readdirSync(dir).filter(x => x.endsWith('.ts'))) {
    const lines = readFileSync(dir + f, 'utf8').split('\n')
    total += lines.filter(l => /transitionDispatch\(/u.test(l) && !/^import|from '/u.test(l.trim())).length
    const counts = { terminal: 0, submitted: 0 }
    lines.forEach((line, n) => {
      const m = /transitionDispatch\([^,]+,\s*(\{\s*type:\s*'([a-z_]+)'|([A-Za-z]+))/u.exec(line)
      if (m === null) return
      const event = m[2] ?? `var:${m[3]}`
      const key = `${f}|${event}`
      if (key in EXEMPT) { exempted += 1; return }
      const after = lines.slice(n + 1, n + 1 + WINDOW).join('\n')
      const hook = event === 'handed_off' ? /hooks\?\.submitted\(/u : /hooks\?\.terminal\(/u
      assert.match(after, hook, `${f}:${n + 1} 的 transitionDispatch(${event}) 之后 ${WINDOW} 行内没有登记对应钩子（写终态 / submitted 的调用点必须逐一配对）`)
      counts[event === 'handed_off' ? 'submitted' : 'terminal'] += 1
      paired += 1
    })
    // 逐文件计数：两个相邻的写入点不能共用一个钩子调用。
    const hooks = { terminal: lines.filter(l => /hooks\?\.terminal\(/u.test(l)).length, submitted: lines.filter(l => /hooks\?\.submitted\(/u.test(l)).length }
    assert.deepEqual(counts, hooks, `${f}：需配对的写入点与钩子调用次数不等`)
  }
  assert.equal(paired + exempted, total, `有 transitionDispatch 调用没被识别（识别 ${paired + exempted} / 共 ${total}）：正则失配就会漏检`)
  assert.equal(exempted, Object.keys(EXEMPT).length, '每条豁免都要对得上一个真实调用点（过期的豁免要删）')
})

test('⑧ 重新探测结算（recovery.ts 的结算路径）同样通知终态钩子，且只通知一次', async () => {
  const h = await dispatchHarness()
  const a = await h.dispatched('m-1', '@codex a')
  h.executors.failTakeover(a.sessionId)
  const r = await h.restart()
  try {
    const seen: string[] = []
    r.dispatch.onTerminal(d => { seen.push(`${d.dispatch_id}:${d.state}`) })
    h.executors.recoverTakeover(a.sessionId)
    h.executors.writeTurn(a.sessionId, a.executionId, 'completed', 'ok')
    await r.dispatch.reprobe(a.executionId)
    await r.dispatch.idle()
    assert.deepEqual(seen, [`${a.dispatchId}:settled`])
  } finally { await r.f.close() }
})


// ------------------------------------------------ F033 T033（FR-010、AC-010）：关停

const someDispatch = (id: string) => ({ dispatch_id: id }) as unknown as Dispatch

test('F033：close() 丢弃排队中的通知；执行中的通知链在碰下一个监听器（存储）前发现已关闭即返回', async () => {
  const hooks = new DispatchHooks(() => {})
  hooks.markReady()
  let release!: () => void
  const blocked = new Promise<void>(r => { release = r })
  let entered = false
  const touched: string[] = []
  hooks.onTerminal(async d => { if (d.dispatch_id === 'a') { entered = true; await blocked } })
  hooks.onTerminal(d => { touched.push(d.dispatch_id) })
  hooks.terminal(someDispatch('a'))
  while (!entered) await new Promise(r => setTimeout(r, 1))
  hooks.terminal(someDispatch('b')) // 已登记、还没轮到（setTimeout 0 之后才跑）
  hooks.close()
  release()
  await hooks.idle()
  hooks.terminal(someDispatch('c')) // 关闭之后的登记
  await hooks.idle()
  await new Promise(r => setTimeout(r, 5))
  assert.deepEqual(touched, [], '关闭后不再调用任何监听器')
})

test('F033：facade.close() 可等待且有上限——在途交付卡住时最多等 closeWaitMs 就返回', async () => {
  const f = await coreFixture()
  const executors = new FakeExecutors()
  const core = await createCoreFacade({
    store: f.store, operations: f.operations, executors, runtimes: executors, readSessionEvents: executors.readSessionEvents,
    subscribeChanges: () => () => {}, fallbackWorkspace: '/repo', scratch: fakeScratch(), now: f.now, startWindowMs: 1, closeWaitMs: 200,
  })
  try {
    const { room } = await core.tasks.createTask({ goal: 'g', idempotencyKey: 'k' })
    const unhold = executors.hold('start')
    const sent = await core.dispatch.send({ roomId: room.room_id, clientMessageId: 'm', body: '@codex', mentions: [{ comboRef: CODEX.comboRef }] })
    assert.ok(sent.ok)
    while (executors.calls.start.length === 0) await new Promise(r => setTimeout(r, 2))
    const t0 = Date.now()
    await core.close()
    const elapsed = Date.now() - t0
    assert.ok(elapsed >= 150 && elapsed < 1500, `卡住的交付最多等约 200ms（实际 ${elapsed}ms）`)
    unhold()
  } finally { await f.close().catch(() => undefined) }
})

test('F033：startDispatch 各步之间检查已中止——启动途中关闭则不再对账 / 补发 / 扫描（不写存储）', async () => {
  const f = await coreFixture()
  const executors = new FakeExecutors()
  let closed = false
  const writes: string[] = []
  const put = f.store.put.bind(f.store)
  f.store.put = (async (table: never, record: never) => { writes.push(table); return put(table, record) }) as typeof f.store.put
  const list = executors.list.bind(executors)
  executors.list = async () => { closed = true; return list() } // 探测期间宿主开始关停
  const core = await createCoreFacade({
    store: f.store, operations: f.operations, executors, runtimes: executors, readSessionEvents: executors.readSessionEvents,
    subscribeChanges: () => () => {}, fallbackWorkspace: '/repo', scratch: fakeScratch(), now: f.now, isClosed: () => closed,
  })
  try {
    assert.deepEqual(writes, [], '中止后没有对账、补发与排期扫描的写入')
    assert.equal(core.dispatch.isReady, false, '没有跑启动对账')
  } finally { await core.close(); await f.close().catch(() => undefined) }
})

test('F033（T037 实测补齐）：执行中的监听器在关闭之后醒来写存储 → 当场拒绝、不碰底层存储；钩子之外的在途写入照常', async () => {
  const f = await coreFixture()
  try {
    const logs: string[] = []
    const hooks = new DispatchHooks(m => { logs.push(m) })
    hooks.markReady()
    const guarded = guardHookWrites(f.store, f.operations)
    let release!: () => void
    const blocked = new Promise<void>(r => { release = r })
    let entered = false
    const room = (id: string) => ({ room_id: id, title: id, state: 'active' as const, created_at: f.now() })
    hooks.onTerminal(async () => { entered = true; await blocked; await guarded.store.put('rooms', room('rom_from_hook')) })
    hooks.terminal(someDispatch('a'))
    while (!entered) await new Promise(r => setTimeout(r, 1))
    hooks.close()
    release()
    await hooks.idle()
    assert.equal(f.store.get('rooms', 'rom_from_hook'), undefined, '关闭后监听器的写入没有落到存储')
    assert.ok(logs.some(l => l.includes('关停中')), logs.join('\n'))
    await guarded.store.put('rooms', room('rom_delivery'))
    assert.equal(f.store.get('rooms', 'rom_delivery')?.title, 'rom_delivery', '钩子之外的写入照常')
  } finally { await f.close().catch(() => undefined) }
})
