/**
 * F011 生命周期操作的可恢复性（`DR-008`、`NFR-001`、`AC-014`、`AC-018`；design §5「生命周期操作」，DOC-005 / 006 / 007 / 017 / 018）。
 *
 * T012：驱动器本身——操作写入（kind = lifecycle、首阶段、规范化请求）、同键先查（settled 原样返回 / pending 接着做 / 异参
 * idempotency_conflict / failed 返回原失败）、同作用域至多一个 pending 操作（新动作 scope_closing，不排队）、阶段推进时
 * 下一阶段的目标集合先存后写（崩溃后按已存集合续做、不重算）、续做只经 `resume()` 在队列外异步进行。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { executionIdOf, lifecycleOpIdOf } from '@qiaozhi/orkest-core-domain'
import type { Operation } from '@qiaozhi/orkest-core-domain'

import { LifecycleOps } from '../src/lifecycle-ops.ts'
import type { LifecycleHandler, LifecycleIntent } from '../src/lifecycle-ops.ts'
import { SerialQueue } from '../src/queue.ts'
import { coreFixture } from './support/core.ts'
import type { CoreFixture } from './support/core.ts'
import { fakeScratch } from './support/fake-scratch.ts'

const AT = '2026-10-12T10:00:00.000Z'

/** 试验动作：a →（定下目标集合）→ b →（逐个处理目标）→ 完成；可在指定阶段抛错模拟崩溃。 */
function probe(log: string[], crashAt?: { phase: string; times: number }): LifecycleHandler {
  return {
    first: 'a',
    async run(phase: string, op: Operation, intent: LifecycleIntent) {
      log.push(`${phase}:${JSON.stringify(intent.targets?.items ?? [])}`)
      if (crashAt !== undefined && crashAt.phase === phase && crashAt.times > 0) { crashAt.times -= 1; throw new Error(`崩溃于 ${phase}`) }
      if (phase === 'a') return { next: 'b', targets: { items: ['x', 'y'] } }
      if (phase === 'b') return { done: true }
      return { fail: `unknown_phase:${phase}` }
    },
  }
}

function opsOf(f: CoreFixture, handler: LifecycleHandler) {
  const queue = new SerialQueue()
  const ops = new LifecycleOps({ store: f.store, operations: f.operations, now: f.now, inQueue: task => queue.run(task) })
  ops.register('probe', handler)
  return ops
}

async function seedRooms(f: CoreFixture): Promise<void> {
  await f.store.put('tasks', { task_id: 'T', goal: 'g', lifecycle: 'open', work_state: 'idle', pinned: false, starred: false, created_at: AT, updated_at: AT })
  await f.store.put('rooms', { room_id: 'R1', task_id: 'T', title: 'r1', state: 'active', created_at: AT })
  await f.store.put('rooms', { room_id: 'R2', task_id: 'T', title: 'r2', state: 'active', created_at: AT })
  await f.store.put('rooms', { room_id: 'S', title: 'solo', state: 'active', created_at: AT })
}

test('T012 操作写入与推进：kind = lifecycle、首阶段、规范化请求；下一阶段的目标集合先存进 intent.targets 再执行；最后 settled', async () => {
  const f = await coreFixture()
  try {
    await seedRooms(f)
    const log: string[] = []
    const ops = opsOf(f, probe(log))
    const r = await ops.start({ action: 'probe', scope: { taskId: 'T' }, request: { taskId: 'T', n: 1 }, key: 'k1' })
    assert.ok(!('code' in r), JSON.stringify(r))
    const op = f.store.get('operations', lifecycleOpIdOf('probe', 'k1'))!
    assert.deepEqual([op.kind, op.state, op.phase], ['lifecycle', 'settled', 'b'])
    assert.deepEqual((op.intent as LifecycleIntent).request, { taskId: 'T', n: 1 })
    assert.deepEqual((op.intent as LifecycleIntent).targets?.items, ['x', 'y'])
    assert.deepEqual(log, ['a:[]', 'b:["x","y"]'], 'b 阶段看到的是 a 阶段先存下的集合')
  } finally { await f.close() }
})

test('T012 同键先查：settled 原样返回不重跑；异参 idempotency_conflict；failed 返回原失败', async () => {
  const f = await coreFixture()
  try {
    await seedRooms(f)
    const log: string[] = []
    const ops = opsOf(f, probe(log))
    await ops.start({ action: 'probe', scope: { taskId: 'T' }, request: { taskId: 'T' }, key: 'k1' })
    const again = await ops.start({ action: 'probe', scope: { taskId: 'T' }, request: { taskId: 'T' }, key: 'k1' })
    assert.ok(!('code' in again) && again.state === 'settled')
    assert.equal(log.length, 2, '已完成的操作不重跑任何阶段')
    const conflict = await ops.start({ action: 'probe', scope: { taskId: 'T' }, request: { taskId: 'T', other: true }, key: 'k1' })
    assert.ok('code' in conflict && conflict.code === 'idempotency_conflict')

    const failing = opsOf(f, { first: 'a', run: async () => ({ fail: 'stop_failed:dsp_1:被拒' }) })
    const failed = await failing.start({ action: 'probe', scope: { roomId: 'S' }, request: {}, key: 'k2' })
    assert.ok(!('code' in failed) && failed.state === 'failed' && failed.outcome === 'stop_failed:dsp_1:被拒')
    const replay = await failing.start({ action: 'probe', scope: { roomId: 'S' }, request: {}, key: 'k2' })
    assert.ok(!('code' in replay) && replay.outcome === 'stop_failed:dsp_1:被拒', '再试须新键')
  } finally { await f.close() }
})

test('T012 崩溃后同键重放：从已存阶段接着做，按已存的目标集合续做、不回到首阶段', async () => {
  const f = await coreFixture()
  try {
    await seedRooms(f)
    const log: string[] = []
    const ops = opsOf(f, probe(log, { phase: 'b', times: 1 }))
    await assert.rejects(ops.start({ action: 'probe', scope: { taskId: 'T' }, request: { taskId: 'T' }, key: 'k1' }), /崩溃于 b/)
    const op = f.store.get('operations', lifecycleOpIdOf('probe', 'k1'))!
    assert.deepEqual([op.state, op.phase], ['pending', 'b'])
    const resumed = await ops.start({ action: 'probe', scope: { taskId: 'T' }, request: { taskId: 'T' }, key: 'k1' })
    assert.ok(!('code' in resumed) && resumed.state === 'settled')
    assert.deepEqual(log, ['a:[]', 'b:["x","y"]', 'b:["x","y"]'])
  } finally { await f.close() }
})

test('T012 同作用域至多一个 pending 操作：任务作用域挡住同任务任一 Room 的新动作，反之亦然；不相交的作用域不受影响', async () => {
  const f = await coreFixture()
  try {
    await seedRooms(f)
    const hold: { release?: () => void } = {}
    const blocked = new Promise<void>(resolve => { hold.release = resolve })
    const slow: LifecycleHandler = { first: 'a', run: async () => { await blocked; return { done: true } } }
    const ops = opsOf(f, slow)
    const first = ops.start({ action: 'probe', scope: { taskId: 'T' }, request: { taskId: 'T' }, key: 'k1' })
    await new Promise(r => setTimeout(r, 10))
    const onRoom = await ops.start({ action: 'probe', scope: { roomId: 'R2' }, request: { roomId: 'R2' }, key: 'k2' })
    assert.ok('code' in onRoom && onRoom.code === 'scope_closing', JSON.stringify(onRoom))
    const onTask = await ops.start({ action: 'probe', scope: { taskId: 'T' }, request: { taskId: 'T' }, key: 'k3' })
    assert.ok('code' in onTask && onTask.code === 'scope_closing')
    hold.release?.()
    const solo = await ops.start({ action: 'probe', scope: { roomId: 'S' }, request: { roomId: 'S' }, key: 'k4' })
    assert.ok(!('code' in solo))
    await first
    assert.equal(f.store.list('operations').filter(o => o.kind === 'lifecycle').length, 2, '被挡的动作不写操作记录')
  } finally { await f.close() }
})

test('T012 续做只经 resume()：重开存储后 pending 操作不自动推进；resume() 在队列外异步做完；并发重复驱动只跑一次', async () => {
  const f0 = await coreFixture()
  await seedRooms(f0)
  const crash = { phase: 'b', times: 1 }
  const log: string[] = []
  await assert.rejects(opsOf(f0, probe(log, crash)).start({ action: 'probe', scope: { taskId: 'T' }, request: { taskId: 'T' }, key: 'k1' }))
  const f = await f0.reopen()
  try {
    const ops = opsOf(f, probe(log))
    await new Promise(r => setTimeout(r, 10))
    assert.equal(f.store.get('operations', lifecycleOpIdOf('probe', 'k1'))?.state, 'pending', '构造不续做')
    await Promise.all([ops.resume(), ops.resume()])
    assert.equal(f.store.get('operations', lifecycleOpIdOf('probe', 'k1'))?.state, 'settled')
    assert.deepEqual(log, ['a:[]', 'b:["x","y"]', 'b:["x","y"]'], '续做从 b 开始且只跑一次')
  } finally { await f.close() }
})

test('T012 结构：Core 门开之后才续做（index.ts 在 gate.open 之后队列外调用 resumeLifecycle，不挂进派工启动队列）', async () => {
  const { readFileSync } = await import('node:fs')
  const index = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8')
  // 开门收在 `migrateThenOpen`（open-gate.ts，迁移 → 开门）；resumeLifecycle 必须在它返回之后。
  const open = index.indexOf('migrateThenOpen(gate, created)')
  const resume = index.indexOf('resumeLifecycle()')
  assert.ok(open > 0 && resume > open, 'resumeLifecycle 在开门（migrateThenOpen）之后')
  assert.match(index.slice(resume - 20, resume), /void created\.$/u, '异步、不等它')
  const startup = readFileSync(new URL('../src/dispatch-startup.ts', import.meta.url), 'utf8')
  assert.equal(startup.includes('lifecycle'), false, '不进派工启动队列')
})

// ---------------------------------------------------------------- T015：关闭的逐写崩溃矩阵与真实重建 facade

/** 在第 k 次写（启用后计数）时抛错一次的存储包装；同一底层存储只包一次（串行链按存储对象登记）。 */
function crashing() {
  let countdown: number | undefined
  let writes = 0
  const cache = new WeakMap<object, CoreFixture['store']>()
  const wrap = (store: CoreFixture['store']): CoreFixture['store'] => cache.get(store) ?? cache.set(store, {
    ...store, get: store.get.bind(store), list: store.list.bind(store), snapshot: store.snapshot.bind(store), open: store.open.bind(store), close: store.close.bind(store),
    nextMessageSeq: store.nextMessageSeq.bind(store), nextExecutionSequence: store.nextExecutionSequence.bind(store),
    put: async (table, record) => {
      if (countdown !== undefined) {
        writes++
        if (--countdown === 0) { countdown = undefined; throw new Error(`崩溃于第 ${writes} 次写（${table}）`) }
      }
      return store.put(table, record)
    },
  }).get(store)!
  return { wrap, arm: (k: number) => { countdown = k; writes = 0 }, count: () => writes, disarm: () => { countdown = undefined } }
}

/** 三个 Room（主会话 + R2 活跃、R3 用户结束）+ 一条已结算实现；关闭后的终态快照。 */
async function closeScenario(crashAt?: number) {
  const { lifecycleHarness, ok } = await import('./support/lifecycle-harness.ts')
  const { answered } = await import('./support/mode-harness.ts')
  const c = crashing()
  const x = await lifecycleHarness({ wrapStore: c.wrap })
  try {
    const impl = await answered(x.h, 'm-1', 'implement', '写好了。')
    await x.addRoom('R2')
    await x.addRoom('R3', { state: 'ended', ended_at: x.h.f.now(), end_reason: 'user' })
    const fingerprint = ok(await x.lifecycle.previewWindDown({ scope: { taskId: x.h.task.task_id }, action: 'close' })).fingerprint
    const input = { taskId: x.h.task.task_id, fingerprint, idempotencyKey: 'c' }
    c.arm(crashAt ?? Number.MAX_SAFE_INTEGER)
    const first = await x.lifecycle.closeTask(input).then(r => r, (e: unknown) => e)
    const writes = c.count()
    c.disarm()
    if (crashAt !== undefined) {
      assert.ok(first instanceof Error, `第 ${crashAt} 次写应当崩溃`)
      ok(await x.lifecycle.closeTask(input)) // 同键重放接着做
    }
    const s = x.h.f.store
    return {
      writes,
      state: {
        task: s.get('tasks', x.h.task.task_id)?.lifecycle,
        rooms: [x.h.room.room_id, 'R2', 'R3'].map(id => [s.get('rooms', id)?.state, s.get('rooms', id)?.end_reason]),
        adoption: s.get('dispatches', impl.dispatch_id)?.adoption,
        events: s.list('lifecycle_events').map(e => `${e.kind}:${e.room_id ?? ''}`).sort(),
        op: s.get('operations', lifecycleOpIdOf('close', 'c'))?.state,
      },
    }
  } finally { await x.h.f.close() }
}

test('T015 逐写崩溃矩阵：关闭的每一次写之前崩溃，同键重放后终态与不崩溃时一致（不重复事件、不漏会话）', async () => {
  const baseline = await closeScenario()
  assert.equal(baseline.state.op, 'settled')
  assert.ok(baseline.writes >= 12, `关闭应有多次写（操作记录 + 任务 + 会话 + 采纳 + 事件，实际 ${baseline.writes}）`)
  for (let k = 1; k <= baseline.writes; k++) {
    const crashed = await closeScenario(k)
    assert.deepEqual(crashed.state, baseline.state, `第 ${k} 次写崩溃后重放`)
  }
})

test('T015 真实重建 facade：关闭停在 closing（停止请求已发出）时崩溃，重启后门开前作用域仍拒绝派工，resumeLifecycle 续停并写完关闭', async () => {
  const { createCoreFacade } = await import('../src/wiring.ts')
  const { FakeExecutors } = await import('./support/fake-executors.ts')
  const f0 = await coreFixture()
  const executors = new FakeExecutors()
  executors.setCapabilities('codex', { stop: true })
  const hostOf = (fx: CoreFixture) => ({
    store: fx.store, operations: fx.operations, executors, runtimes: executors, readSessionEvents: executors.readSessionEvents,
    subscribeChanges: () => () => undefined, fallbackWorkspace: '/repo', scratch: fakeScratch(), now: fx.now, startWindowMs: 1, closeWaitMs: 50,
  })
  const until = async (check: () => boolean) => { for (let i = 0; i < 400 && !check(); i++) await new Promise(r => setTimeout(r, 5)) }
  const local = executors.local.bind(executors)
  executors.local = async () => { const r = await local(); return { ...r, adapters: r.adapters.map(a => ({ ...a, availableModels: ['gpt-5-codex'] })) } }
  const cores: { close(): Promise<void> }[] = []
  try {
  const core1 = await createCoreFacade(hostOf(f0))
  cores.push(core1)
  const combo = (await core1.combos()).find(c => c.executorId === 'codex')!
  const { task, room } = await core1.tasks.createTask({ goal: 'g', idempotencyKey: 'k' })
  const sent = await core1.dispatch.send({ roomId: room.room_id, clientMessageId: 'm', body: '@codex', mentions: [{ comboRef: combo.comboRef }], mode: 'implement' })
  assert.ok(sent.ok)
  const dispatchId = sent.dispatches[0]!.dispatch_id
  await until(() => f0.store.get('dispatches', dispatchId)?.state === 'submitted')
  const realStop = executors.stop.bind(executors)
  executors.stop = req => { executors.calls.stop.push(req); return new Promise(() => undefined) } // 停止请求发出后进程崩溃
  const preview = await core1.lifecycle.previewWindDown({ scope: { taskId: task.task_id }, action: 'close' })
  assert.ok(!('code' in preview))
  void core1.lifecycle.closeTask({ taskId: task.task_id, fingerprint: preview.fingerprint, idempotencyKey: 'c' })
  await until(() => executors.calls.stop.length > 0)
  await core1.close()
  const f = await f0.reopen()
  try {
    executors.stop = realStop
    const core2 = await createCoreFacade(hostOf(f))
    cores.push(core2)
    const refused = await core2.dispatch.send({ roomId: room.room_id, clientMessageId: 'm2', body: '@codex', mentions: [{ comboRef: combo.comboRef }], mode: 'implement' })
    assert.equal(refused.ok ? undefined : refused.code, 'scope_closing', '续做完成前持久闸仍在')
    const resumed = core2.resumeLifecycle()
    const session = f.store.get('executions', executionIdOf(dispatchId))!.executor_session_id
    executors.emit(session, { kind: 'status', state: 'stopped', at: 1_790_000_000_000, elapsedMs: 0 })
    await resumed
    assert.equal(f.store.get('tasks', task.task_id)?.lifecycle, 'closed')
    assert.equal(f.store.get('dispatches', dispatchId)?.state, 'settled')
    assert.equal(f.store.get('operations', lifecycleOpIdOf('close', 'c'))?.state, 'settled')
    assert.equal(executors.calls.stop.length, 1, '续做不重复停止已发出的停止')
  } finally { await f.close() }
  } finally { for (const c of cores) await c.close().catch(() => undefined) }
})


// ---------------------------------------------------------------- T018：转成任务的各写边界

async function linkScenario(crashAt?: number) {
  const { lifecycleHarness, ok } = await import('./support/lifecycle-harness.ts')
  const c = crashing()
  const x = await lifecycleHarness({ wrapStore: c.wrap })
  try {
    await x.addRoom('S', {}, true)
    const input = { roomId: 'S', goal: '把缓存层做完', idempotencyKey: 'l' }
    c.arm(crashAt ?? Number.MAX_SAFE_INTEGER)
    const first = await x.lifecycle.linkToNewTask(input).then(r => r, (e: unknown) => e)
    const writes = c.count()
    c.disarm()
    if (crashAt !== undefined) {
      assert.ok(first instanceof Error, `第 ${crashAt} 次写应当崩溃`)
      ok(await x.lifecycle.linkToNewTask(input))
    }
    const s = x.h.f.store
    const room = s.get('rooms', 'S')
    return {
      writes,
      state: {
        tasks: s.list('tasks').length, linked: room?.task_id !== undefined && s.get('tasks', room.task_id) !== undefined, rooms: s.list('rooms').length,
        events: s.list('lifecycle_events').map(e => e.kind).sort(), op: s.get('operations', lifecycleOpIdOf('link_to_task', 'l'))?.state,
      },
    }
  } finally { await x.h.f.close() }
}

test('T018 转成任务的逐写崩溃：每一次写之前崩溃，同键重放后终态一致（一个任务、Room 关联到它、一条事件）', async () => {
  const baseline = await linkScenario()
  assert.equal(baseline.state.op, 'settled')
  for (let k = 1; k <= baseline.writes; k++) assert.deepEqual((await linkScenario(k)).state, baseline.state, `第 ${k} 次写崩溃后重放`)
})
