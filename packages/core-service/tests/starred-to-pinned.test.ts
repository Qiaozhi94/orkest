/**
 * F038 T009（`DR-001` / `AC-002`；design §3；静默失效 #2）—— 逐任务 `starred → pinned` 一次性迁移：
 * 门开之前执行；不变量「任何对任务置顶标记的写入之前，先持久写下该任务的迁移记录」由迁移与 `setFlags` 共同遵守；
 * 失败取舍：记录写失败 → 任务不动、下次重试；记录已写而置顶写失败 → 漏迁、不重试；`starred` 原样保留。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { TaskService, starMigrationKey } from '../src/tasks.ts'
import { coreFixture } from './support/core.ts'
import type { CoreFixture } from './support/core.ts'

const depsOf = (f: CoreFixture) => ({ store: f.store, operations: f.operations, now: f.now })

test('逐个迁移：starred 且未置顶 → 置顶（starred 保留、写记录）；未 starred 只写记录、不动标记', async () => {
  const f = await coreFixture()
  try {
    const t = new TaskService(depsOf(f))
    const a = (await t.createTask({ goal: 'A', idempotencyKey: 'ka' })).task
    const b = (await t.createTask({ goal: 'B', idempotencyKey: 'kb' })).task
    await f.store.put('tasks', { ...a, starred: true })

    await t.migrateStarredToPinned()

    const a2 = f.store.get('tasks', a.task_id)!
    assert.equal(a2.pinned, true, 'A 被置顶')
    assert.equal(a2.starred, true, 'starred 原样保留')
    assert.ok(f.store.get('idempotency', starMigrationKey(a.task_id)) !== undefined, 'A 有迁移记录')
    assert.equal(f.store.get('tasks', b.task_id)?.pinned, false, 'B 未置顶')
    assert.ok(f.store.get('idempotency', starMigrationKey(b.task_id)) !== undefined, 'B 也写记录（此后不再碰）')
  } finally { await f.close() }
})

test('已有记录 → 跳过：已迁移任务取消置顶后重跑不复置', async () => {
  const f = await coreFixture()
  try {
    const t = new TaskService(depsOf(f))
    const a = (await t.createTask({ goal: 'A', idempotencyKey: 'ka' })).task
    await f.store.put('tasks', { ...a, starred: true })
    await t.migrateStarredToPinned()
    assert.equal(f.store.get('tasks', a.task_id)?.pinned, true)
    await t.setFlags(a.task_id, { pinned: false })
    await t.migrateStarredToPinned()
    assert.equal(f.store.get('tasks', a.task_id)?.pinned, false, '已迁移的不复置')
  } finally { await f.close() }
})

test('用户写路径：无记录时 setFlags 先补记录；先于迁移的标记写使迁移不再置顶', async () => {
  const f = await coreFixture()
  try {
    const t = new TaskService(depsOf(f))
    const a = (await t.createTask({ goal: 'A', idempotencyKey: 'ka' })).task
    await f.store.put('tasks', { ...a, starred: true })
    await t.setFlags(a.task_id, { pinned: false })
    assert.ok(f.store.get('idempotency', starMigrationKey(a.task_id)) !== undefined, 'setFlags 补了记录')
    await t.migrateStarredToPinned()
    assert.equal(f.store.get('tasks', a.task_id)?.pinned, false, '迁移尊重用户：不置顶')
  } finally { await f.close() }
})

test('F038-CODE-013：关闭门后迁移在下一个任务前停下（不再落盘、不再 resumeLifecycle）', async () => {
  const f = await coreFixture()
  try {
    const a = (await new TaskService(depsOf(f)).createTask({ goal: 'A', idempotencyKey: 'ka' })).task
    const b = (await new TaskService(depsOf(f)).createTask({ goal: 'B', idempotencyKey: 'kb' })).task
    await f.store.put('tasks', { ...a, starred: true })
    await f.store.put('tasks', { ...b, starred: true })
    let closed = false
    const store = new Proxy(f.store, {
      get(target, prop, receiver) {
        if (prop === 'put') return async (table: string, record: unknown) => {
          await (target.put as (t: string, r: unknown) => Promise<void>)(table, record)
          if (table === 'idempotency') closed = true
        }
        return Reflect.get(target, prop, receiver)
      },
    }) as CoreFixture['store']
    const t = new TaskService({ store, operations: f.operations, now: f.now, isClosed: () => closed })
    await t.migrateStarredToPinned()
    assert.equal(f.store.get('tasks', a.task_id)?.pinned, true, 'A 已迁移')
    assert.equal(f.store.get('tasks', b.task_id)?.pinned, false, 'B 未迁移（关停后停下）')
    assert.equal(f.store.get('idempotency', starMigrationKey(b.task_id)), undefined, 'B 无迁移记录')
  } finally { await f.close() }
})

test('F038-CODE-015：关闭重开后已迁移任务不复置、仍可手动置顶（A/B 组合）', async () => {
  const f = await coreFixture()
  try {
    const t = new TaskService(depsOf(f))
    const a = (await t.createTask({ goal: 'A', idempotencyKey: 'ka' })).task
    const b = (await t.createTask({ goal: 'B', idempotencyKey: 'kb' })).task
    await f.store.put('tasks', { ...a, starred: true })
    await t.migrateStarredToPinned()
    await t.setFlags(a.task_id, { pinned: false })
    const reopened = await f.reopen()
    const t2 = new TaskService(depsOf(reopened))
    await t2.migrateStarredToPinned()
    assert.equal(reopened.store.get('tasks', a.task_id)?.pinned, false, '重开后迁移不再复置')
    assert.equal(reopened.store.get('tasks', b.task_id)?.pinned, false, 'B 从未置顶')
    await t2.setFlags(a.task_id, { pinned: true })
    assert.equal(reopened.store.get('tasks', a.task_id)?.pinned, true, '重开后仍能手动置顶')
  } finally { await f.close().catch(() => undefined) }
})

test('失败取舍：记录写失败 → 不置顶、可重试；记录已写而置顶写失败 → 漏迁、不重试', async () => {
  const f = await coreFixture()
  try {
    const fail = { table: '', on: false }
    const store = new Proxy(f.store, {
      get(target, prop, receiver) {
        if (prop === 'put') return async (table: string, record: unknown) => {
          if (fail.on && table === fail.table) throw new Error('注入的写入失败')
          return (target.put as (t: string, r: unknown) => Promise<void>)(table, record)
        }
        return Reflect.get(target, prop, receiver)
      },
    }) as CoreFixture['store']
    const t = new TaskService({ store, operations: f.operations, now: f.now })
    const a = (await t.createTask({ goal: 'A', idempotencyKey: 'ka' })).task
    await f.store.put('tasks', { ...a, starred: true })

    fail.table = 'idempotency'; fail.on = true
    await t.migrateStarredToPinned()
    assert.equal(f.store.get('tasks', a.task_id)?.pinned, false, '记录写失败 → 不置顶')
    assert.equal(f.store.get('idempotency', starMigrationKey(a.task_id)), undefined, '无记录，下次可重试')
    fail.on = false
    await t.migrateStarredToPinned()
    assert.equal(f.store.get('tasks', a.task_id)?.pinned, true, '重试后置顶')

    const b = (await t.createTask({ goal: 'B', idempotencyKey: 'kb' })).task
    await f.store.put('tasks', { ...b, starred: true })
    fail.table = 'tasks'; fail.on = true
    await t.migrateStarredToPinned()
    assert.equal(f.store.get('tasks', b.task_id)?.pinned, false, '置顶写失败 → 漏迁')
    assert.ok(f.store.get('idempotency', starMigrationKey(b.task_id)) !== undefined, '记录已写')
    fail.on = false
    await t.migrateStarredToPinned()
    assert.equal(f.store.get('tasks', b.task_id)?.pinned, false, '漏迁不重试')
  } finally { await f.close() }
})

test('F038-CODE-015：A 记录写失败 / B 成功 → 开门后用户对 A 置顶再取消 → 重开后 A 不被复置、B 不重迁', async () => {
  const f = await coreFixture()
  try {
    // 仅对 A 的迁移记录注入写失败（B 正常）。
    const a0 = (await new TaskService(depsOf(f)).createTask({ goal: 'A', idempotencyKey: 'ka' })).task
    const b0 = (await new TaskService(depsOf(f)).createTask({ goal: 'B', idempotencyKey: 'kb' })).task
    await f.store.put('tasks', { ...a0, starred: true })
    await f.store.put('tasks', { ...b0, starred: true })
    let failA = true
    const store = new Proxy(f.store, {
      get(target, prop, receiver) {
        if (prop === 'put') return async (table: string, record: { idempotency_key?: string }) => {
          if (failA && table === 'idempotency' && record.idempotency_key === starMigrationKey(a0.task_id)) throw new Error('注入：A 的记录写失败')
          return (target.put as (t: string, r: unknown) => Promise<void>)(table, record)
        }
        return Reflect.get(target, prop, receiver)
      },
    }) as CoreFixture['store']
    const t = new TaskService({ store, operations: f.operations, now: f.now })
    await t.migrateStarredToPinned()
    assert.equal(f.store.get('tasks', a0.task_id)?.pinned, false, 'A 记录写失败 → 未迁移')
    assert.equal(f.store.get('tasks', b0.task_id)?.pinned, true, 'B 迁移成功')

    // 开门后：用户对 A 置顶再取消。此时记录仍写不进去 → 用户写被拒绝（不允许在无记录时改标记），A 保持原状。
    await assert.rejects(() => t.setFlags(a0.task_id, { pinned: true }), /A 的记录写失败/u, '无记录且记录写不进去 → 整个操作失败')
    assert.equal(f.store.get('tasks', a0.task_id)?.pinned, false, '标记不变')
    // 存储恢复后用户操作成功，且先补记录。
    failA = false
    await t.setFlags(a0.task_id, { pinned: true })
    await t.setFlags(a0.task_id, { pinned: false })
    assert.ok(f.store.get('idempotency', starMigrationKey(a0.task_id)) !== undefined, '用户写先补了记录')

    const reopened = await f.reopen()
    const t2 = new TaskService(depsOf(reopened))
    await t2.migrateStarredToPinned()
    assert.equal(reopened.store.get('tasks', a0.task_id)?.pinned, false, '重开后 A 不被复置')
    assert.equal(reopened.store.get('tasks', b0.task_id)?.pinned, true, 'B 保持已迁移，不重迁、不翻转')
  } finally { await f.close().catch(() => undefined) }
})

test('F038-CODE-015：记录已写而置顶写失败 → 重开后同样不重试、不置顶（跨进程）', async () => {
  const f = await coreFixture()
  try {
    const t0 = new TaskService(depsOf(f))
    const a = (await t0.createTask({ goal: 'A', idempotencyKey: 'ka' })).task
    await f.store.put('tasks', { ...a, starred: true })
    const store = new Proxy(f.store, {
      get(target, prop, receiver) {
        if (prop === 'put') return async (table: string, record: unknown) => {
          if (table === 'tasks') throw new Error('注入：置顶写失败')
          return (target.put as (t: string, r: unknown) => Promise<void>)(table, record)
        }
        return Reflect.get(target, prop, receiver)
      },
    }) as CoreFixture['store']
    await new TaskService({ store, operations: f.operations, now: f.now }).migrateStarredToPinned()
    assert.equal(f.store.get('tasks', a.task_id)?.pinned, false, '置顶写失败 → 漏迁')
    assert.ok(f.store.get('idempotency', starMigrationKey(a.task_id)) !== undefined, '记录已写')

    const reopened = await f.reopen()
    await new TaskService(depsOf(reopened)).migrateStarredToPinned()
    assert.equal(reopened.store.get('tasks', a.task_id)?.pinned, false, '重开后不重试（宁可漏迁）')
  } finally { await f.close().catch(() => undefined) }
})

test('F038-CODE-025：两种失败阶段的日志措辞各说各的重试语义（记录失败 → 下次重试；置顶失败 → 漏迁不重试）', async () => {
  const f = await coreFixture()
  const logs: string[] = []
  const original = console.error
  console.error = (...args: unknown[]) => { logs.push(String(args[0])) }
  try {
    const failing = (table: string) => new Proxy(f.store, {
      get(target, prop, receiver) {
        if (prop === 'put') return async (t: string, record: unknown) => {
          if (t === table) throw new Error('注入的写入失败')
          return (target.put as (t: string, r: unknown) => Promise<void>)(t, record)
        }
        return Reflect.get(target, prop, receiver)
      },
    }) as CoreFixture['store']
    const a = (await new TaskService(depsOf(f)).createTask({ goal: 'A', idempotencyKey: 'ka' })).task
    await f.store.put('tasks', { ...a, starred: true })
    await new TaskService({ store: failing('idempotency'), operations: f.operations, now: f.now }).migrateStarredToPinned()
    assert.equal(logs.length, 1)
    assert.match(logs[0]!, /迁移记录没写进去.*下次启动重试/u)
    assert.doesNotMatch(logs[0]!, /漏迁/u)

    logs.length = 0
    await new TaskService({ store: failing('tasks'), operations: f.operations, now: f.now }).migrateStarredToPinned()
    assert.equal(logs.length, 1)
    assert.match(logs[0]!, /已写.*漏迁.*不会重试/u)
    assert.doesNotMatch(logs[0]!, /下次启动重试/u)
  } finally { console.error = original; await f.close() }
})
