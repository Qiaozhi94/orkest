/**
 * F009 T012 / FR-009 / IR-004 / DR-001 / AC-009 — 置顶与收藏写既有字段 `Task.pinned` / `Task.starred`。
 *
 * 只改这两个字段与 `updated_at`，经 `CoreStore.put` 整条写入（静默失效清单 #11）；重启后保持；任务不存在 → typed rejection。
 * 不是状态写接口：`work_state` / `lifecycle` 原样不动（F003 spec §5）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { TaskService } from '../src/logic.ts'
import { coreFixture } from './support/core.ts'

test('setFlags：置顶 / 收藏分别落盘，其余字段不变；重启后保持', async () => {
  let f = await coreFixture()
  try {
    const { task } = await new TaskService(f).createTask({ goal: '补全 README', idempotencyKey: 'k-1' })
    const pinned = await new TaskService(f).setFlags(task.task_id, { pinned: true })
    assert.ok(!('ok' in pinned))
    assert.deepEqual([pinned.pinned, pinned.starred, pinned.work_state, pinned.lifecycle, pinned.goal], [true, false, 'idle', 'open', '补全 README'])
    const both = await new TaskService(f).setFlags(task.task_id, { starred: true })
    assert.ok(!('ok' in both))
    assert.deepEqual([both.pinned, both.starred], [true, true], '只改传入的字段')
    assert.ok(both.updated_at >= task.updated_at)
    f = await f.reopen()
    const reread = new TaskService(f).getTask(task.task_id)
    assert.deepEqual([reread?.pinned, reread?.starred], [true, true])
    await new TaskService(f).setFlags(task.task_id, { pinned: false })
    assert.deepEqual([new TaskService(f).getTask(task.task_id)?.pinned, new TaskService(f).getTask(task.task_id)?.starred], [false, true])
  } finally { await f.close() }
})

test('setFlags：任务不存在 → task_not_found，不写任何记录', async () => {
  const f = await coreFixture()
  try {
    const out = await new TaskService(f).setFlags('no-such-task', { pinned: true })
    assert.deepEqual('ok' in out ? [out.ok, out.code] : [], [false, 'task_not_found'])
    assert.equal(f.store.list('tasks').length, 0)
  } finally { await f.close() }
})

test('setFlags 经 CoreStore.put 写入（schema 先校验）：写入走的是 put，不是 domain 表的直接写', async () => {
  const f = await coreFixture()
  try {
    const { task } = await new TaskService(f).createTask({ goal: 'g', idempotencyKey: 'k-2' })
    const calls: string[] = []
    const store = new Proxy(f.store, { get(target, prop, receiver) { const v = Reflect.get(target, prop, receiver); return prop === 'put' ? (t: string, r: unknown) => { calls.push(t); return (v as (t: string, r: unknown) => Promise<void>).call(target, t, r) } : typeof v === 'function' ? v.bind(target) : v } })
    await new TaskService({ ...f, store } as never).setFlags(task.task_id, { starred: true })
    // F038（DR-001）：无迁移记录时 setFlags 先补写迁移记录（idempotency），再写 tasks——两次都经 CoreStore.put（非 domain 表直写）。
    assert.deepEqual(calls, ['idempotency', 'tasks'])
  } finally { await f.close() }
})

test('F009-CODE-002：同一任务并发置顶 + 收藏按 taskId 串行，两次都生效（读-改-写不丢更新）', async () => {
  const f = await coreFixture()
  try {
    const tasks = new TaskService(f)
    const { task } = await tasks.createTask({ goal: 'g', idempotencyKey: 'k-race' })
    const [a, b] = await Promise.all([tasks.setFlags(task.task_id, { pinned: true }), tasks.setFlags(task.task_id, { starred: true })])
    assert.ok(!('ok' in a) && !('ok' in b))
    const final = tasks.getTask(task.task_id)
    assert.deepEqual([final?.pinned, final?.starred], [true, true], `丢更新：pinned=${final?.pinned} starred=${final?.starred}`)
  } finally { await f.close() }
})

test('F009-CODE-024：同一 taskId 的前一次写入抛错，不堵塞紧随其后的并发 setFlags（链上吞掉前一次的失败）', async () => {
  const f = await coreFixture()
  try {
    const { task } = await new TaskService(f).createTask({ goal: 'g', idempotencyKey: 'k-throw' })
    let failOnce = true
    const store = new Proxy(f.store, { get(target, prop, receiver) {
      const v = Reflect.get(target, prop, receiver)
      if (prop === 'put') return async (t: string, r: unknown) => { if (failOnce) { failOnce = false; throw new Error('磁盘满（注入）') } return (v as (t: string, r: unknown) => Promise<void>).call(target, t, r) }
      return typeof v === 'function' ? v.bind(target) : v
    } })
    const tasks = new TaskService({ ...f, store } as never)
    const [first, second] = await Promise.allSettled([tasks.setFlags(task.task_id, { pinned: true }), tasks.setFlags(task.task_id, { starred: true })])
    assert.equal(first.status, 'rejected', '第一次写入抛错照实抛给调用方')
    assert.equal(second.status, 'fulfilled', '同一 taskId 的第二次不被前一次的失败堵住')
    assert.deepEqual([tasks.getTask(task.task_id)?.pinned, tasks.getTask(task.task_id)?.starred], [false, true])
  } finally { await f.close() }
})

test('F009-CODE-021：非法入参（非布尔旗标、空旗标、taskId 非字符串）→ invalid_input 拒绝，不抛 ZodError、不写记录', async () => {
  const f = await coreFixture()
  try {
    const tasks = new TaskService(f)
    const { task } = await tasks.createTask({ goal: 'g', idempotencyKey: 'k-bad' })
    const before = tasks.getTask(task.task_id)
    for (const [id, flags] of [[task.task_id, { pinned: 'yes' }], [task.task_id, {}], [42, { pinned: true }], [task.task_id, { starred: null }]] as const) {
      const out = await tasks.setFlags(id as never, flags as never)
      assert.deepEqual('ok' in out ? [out.ok, out.code] : ['written'], [false, 'invalid_input'], JSON.stringify(flags))
    }
    assert.deepEqual(tasks.getTask(task.task_id), before)
  } finally { await f.close() }
})
