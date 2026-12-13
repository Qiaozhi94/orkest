/**
 * F020 T004（`IR-001`、`AC-009`；design §4「IR-001 `orkestAttention`」）——Core 给通知插件的只读 Attention 服务。
 *
 * - `current()` 与按 Room 的 `orkestProjection.attention` 同一派生（`attentionItems(snapshot, now)`），逐 Room 一致、含弱提醒的 `weak`；
 * - `taskId` 取 Room 现属任务（独立会话转成任务后取新任务，不取派工上的 `task_id` 快照，静默失效 #38），带 `taskTitle` / `roomTitle`；
 * - `changes(signal)` 复用 Core 的合并节拍：取消即结束、Core 关闭即结束（#25）；Core 就绪前不产出、`current()` 明确拒绝（不以空数组冒充「全部消失」）；
 * - 经真实 Cordis 登记为 `orkestAttention`，插件可 inject。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'

import type { Room } from '@qiaozhi/orkest-core-domain'

import { OrkestAttention } from '../src/attention-service.ts'
import type { AttentionView } from '../src/attention-service.ts'
import { CoreGate, CoreGateError, ProjectionService } from '../src/logic.ts'
import { ensureUserParticipant } from '../src/room-writer.ts'
import { createCoreFacade } from '../src/wiring.ts'
import type { CoreFacade } from '../src/wiring.ts'
import { DEFAULT_FACTS, dispatchHarness } from './support/dispatch-harness.ts'
import { answered } from './support/mode-harness.ts'
import { coreFixture } from './support/core.ts'
import { FakeExecutors } from './support/fake-executors.ts'
import { fakeScratch } from './support/fake-scratch.ts'

const R2 = 'rom_standalone'

async function harness() {
  const h = await dispatchHarness({ f005: { facts: () => DEFAULT_FACTS } })
  const projection = new ProjectionService({ store: h.f.store, readSessionEvents: h.executors.readSessionEvents, now: () => Date.parse(h.f.now()) })
  await h.f.store.put('rooms', { room_id: R2, title: '独立讨论', state: 'active', created_at: h.f.now() })
  await ensureUserParticipant(h.f, R2)
  return { h, projection }
}

/** 去掉标题装饰，回到 AttentionItem（与按 Room 的投影对比）。 */
const bare = ({ taskTitle: _t, roomTitle: _r, ...item }: AttentionView) => item

test('current() 与按 Room 的 projection.attention 逐 Room 一致，带任务与会话标题', async () => {
  const { h, projection } = await harness()
  try {
    const impl = await answered(h, 'm-1', 'implement', '写好了。')
    const solo = await answered(h, 'm-2', 'implement', '写好了。', undefined, { roomId: R2 })
    const views = projection.attentionViews()
    assert.ok(views.length >= 2, JSON.stringify(views))
    for (const roomId of [h.room.room_id, R2]) {
      assert.deepEqual(views.filter(v => v.roomId === roomId).map(bare), projection.attention(roomId), `Room ${roomId} 一致`)
    }
    const strong = views.find(v => v.ref.id === impl.dispatch_id)
    assert.equal(strong?.weak, undefined)
    assert.deepEqual([strong?.taskId, strong?.taskTitle, strong?.roomTitle], [h.task.task_id, '把 README 的安装段补全', h.room.title])
    const standalone = views.find(v => v.ref.id === solo.dispatch_id)
    assert.deepEqual([standalone?.code, standalone?.roomTitle], ['member_done_no_suggestion', '独立讨论'])
    assert.equal(standalone?.taskId, undefined, '独立会话没有任务')
    assert.equal(standalone !== undefined && 'taskTitle' in standalone, false, '无任务不带任务标题')
  } finally { await h.f.close() }
})

test('#38：独立会话转成任务后，taskId 取 Room 现属任务（派工上的 task_id 快照仍为空）', async () => {
  const { h, projection } = await harness()
  try {
    const talk = await answered(h, 'm-1', 'implement', '写好了。', undefined, { roomId: R2 })
    assert.equal(talk.task_id, undefined, '独立期快照为空')
    const room = h.f.store.get('rooms', R2) as Room
    await h.f.store.put('rooms', { ...room, task_id: h.task.task_id, linked_at: h.f.now() })
    const view = projection.attentionViews().find(v => v.ref.id === talk.dispatch_id)
    assert.deepEqual([view?.taskId, view?.taskTitle, view?.roomTitle], [h.task.task_id, '把 README 的安装段补全', '独立讨论'])
    assert.equal(h.f.store.get('dispatches', talk.dispatch_id)?.task_id, undefined, '转成任务不回写')
  } finally { await h.f.close() }
})

test('F020 AC-007：改名后 current() 带出的是新名（会话改名、任务改名各一次；不缓存旧标题）', async () => {
  const { h, projection } = await harness()
  try {
    const impl = await answered(h, 'm-1', 'implement', '写好了。')
    const before = projection.attentionViews().find(v => v.ref.id === impl.dispatch_id)
    assert.deepEqual([before?.taskTitle, before?.roomTitle], ['把 README 的安装段补全', h.room.title])
    const room = h.f.store.get('rooms', h.room.room_id) as Room
    await h.f.store.put('rooms', { ...room, title: '改过名的会话' })
    const task = h.f.store.get('tasks', h.task.task_id)!
    await h.f.store.put('tasks', { ...task, title: '改过名的任务' })
    const after = projection.attentionViews().find(v => v.ref.id === impl.dispatch_id)
    assert.deepEqual([after?.taskTitle, after?.roomTitle], ['改过名的任务', '改过名的会话'])
  } finally { await h.f.close() }
})

async function facade() {
  const f = await coreFixture()
  const executors = new FakeExecutors()
  const listeners = new Set<() => void>()
  const core = await createCoreFacade({
    store: f.store, operations: f.operations, executors, runtimes: executors, readSessionEvents: executors.readSessionEvents,
    subscribeChanges: l => { listeners.add(l); return () => { listeners.delete(l) } }, fallbackWorkspace: '/repo', scratch: fakeScratch(), now: f.now,
  })
  let closing: Promise<void> | undefined
  /** 收尾：Core 只关一次（用例里先关过也无妨），再关存储——断言失败时也不留定时器把进程挂住。 */
  const close = async (): Promise<void> => { closing ??= core.close(); await closing; await f.close() }
  return { f, core, fire: () => { for (const l of listeners) l() }, listeners, closeCore: () => (closing ??= core.close()), close }
}

/** 真实 Cordis：登记 OrkestAttention，另一个插件 inject 它。 */
async function cordis(gate: CoreGate) {
  const ctx = new Context()
  await ctx.plugin(OrkestAttention, { gate })
  let injected: OrkestAttention | undefined
  await ctx.plugin({ inject: ['orkestAttention'], apply(inner: Context) { injected = (inner as unknown as { orkestAttention: OrkestAttention }).orkestAttention } })
  for (let i = 0; i < 20 && injected === undefined; i++) await new Promise(r => setTimeout(r, 5))
  assert.ok(injected, '插件可 inject orkestAttention')
  return { svc: injected, dispose: () => ctx.fiber.dispose() }
}

const within = <T>(p: Promise<T>, ms = 300): Promise<T | 'hang'> => Promise.race([p, new Promise<'hang'>(resolve => { setTimeout(() => { resolve('hang') }, ms) })])

test('Cordis 登记：current() 转给 Core 投影；changes(signal) 合并节拍、取消即结束', async () => {
  const x = await facade()
  const gate = new CoreGate()
  gate.open(x.core)
  const c = await cordis(gate)
  try {
    await x.core.tasks.createTask({ goal: '目标', idempotencyKey: 'k' })
    assert.deepEqual(c.svc.current(), x.core.projection.attentionViews())
    const ac = new AbortController()
    const it = c.svc.changes(ac.signal)[Symbol.asyncIterator]()
    assert.equal((await within(it.next()) as IteratorResult<void>).done, false, '先立即产出一次')
    x.fire(); x.fire()
    assert.equal((await within(it.next()) as IteratorResult<void>).done, false, '变更后再产出')
    const pending = it.next()
    ac.abort()
    const r = await within(pending)
    assert.notEqual(r, 'hang', '取消后 300ms 内结束')
    assert.equal((r as IteratorResult<void>).done, true)
  } finally { await c.dispose(); await x.close() }
})

test('#25：Core 关闭时，挂在等下一次变化上的 changes() 随之结束', async () => {
  const x = await facade()
  const gate = new CoreGate()
  gate.open(x.core)
  const c = await cordis(gate)
  try {
    const it = c.svc.changes()[Symbol.asyncIterator]()
    assert.equal((await within(it.next()) as IteratorResult<void>).done, false, '就绪后先产出一次')
    const pending = it.next()
    gate.close()
    await x.closeCore()
    const r = await within(pending)
    assert.notEqual(r, 'hang', 'Core 关闭后 300ms 内结束')
    assert.equal((r as IteratorResult<void>).done, true)
    assert.equal(x.listeners.size, 0, '退订合并节拍')
  } finally { await c.dispose(); await x.close() }
})

test('就绪前：current() 抛 not_ready（不以空数组冒充全部消失）；changes() 等到就绪才产出；就绪前关闭 / 取消即结束', async () => {
  const x = await facade()
  const gate = new CoreGate()
  const c = await cordis(gate)
  try {
    assert.throws(() => c.svc.current(), (e: unknown) => e instanceof CoreGateError && e.rejection.code === 'not_ready')
    const it = c.svc.changes()[Symbol.asyncIterator]()
    const first = it.next()
    assert.equal(await within(first, 80), 'hang', '就绪前不产出')
    gate.open(x.core as CoreFacade)
    assert.equal((await within(first) as IteratorResult<void>).done, false, '就绪即产出')
    assert.deepEqual(c.svc.current(), [])
    await it.return?.()

    const ac = new AbortController()
    const unready = new CoreGate()
    const d = await cordis(unready)
    try {
      const aborted = d.svc.changes(ac.signal)[Symbol.asyncIterator]().next()
      ac.abort()
      assert.equal((await within(aborted) as IteratorResult<void>).done, true, '就绪前取消即结束')
      const closing = d.svc.changes()[Symbol.asyncIterator]().next()
      unready.close()
      assert.equal((await within(closing) as IteratorResult<void>).done, true, '就绪前关闭即结束')
    } finally { await d.dispose() }
  } finally { await c.dispose(); await x.close() }
})
