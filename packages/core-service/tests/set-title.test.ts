/**
 * F033 T026 / FR-009 / AC-009 — `orkestTasks.setTitle`：任务行菜单「重命名」。
 *
 * 只写 `title` 与 `updated_at`，经 `CoreStore.put` 整条写入（静默失效清单 #11）；trim 后为空 = 清除、回退到目标首行；
 * 非法入参 / 任务不存在给结构化拒绝、不抛错；与 `setFlags` 按 taskId 共用串行链；不改变「最近活动」排序。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { taskList } from '@qiaozhi/orkest-core-domain'

import { TaskService } from '../src/logic.ts'
import { coreFixture } from './support/core.ts'

test('setTitle：写入 title 与 updated_at，其余字段不变；重启后保持', async () => {
  let f = await coreFixture()
  try {
    const { task } = await new TaskService(f).createTask({ goal: '补全 README\n细节见 issue', idempotencyKey: 'k-1' })
    const renamed = await new TaskService(f).setTitle(task.task_id, '  README 安装段  ')
    assert.ok(!('ok' in renamed))
    assert.deepEqual([renamed.title, renamed.goal, renamed.pinned, renamed.work_state, renamed.lifecycle], ['README 安装段', '补全 README\n细节见 issue', false, 'idle', 'open'])
    assert.ok(renamed.updated_at >= task.updated_at)
    f = await f.reopen()
    assert.equal(new TaskService(f).getTask(task.task_id)?.title, 'README 安装段')
  } finally { await f.close() }
})

test('setTitle：trim 后为空 = 清除 title，列表标题回退到目标首行', async () => {
  const f = await coreFixture()
  try {
    const tasks = new TaskService(f)
    const { task } = await tasks.createTask({ goal: '补全 README\n细节见 issue', idempotencyKey: 'k-1' })
    await tasks.setTitle(task.task_id, '新名字')
    const cleared = await tasks.setTitle(task.task_id, '   ')
    assert.ok(!('ok' in cleared))
    assert.equal('title' in cleared, false, '清除即去掉字段，不写空串')
    const row = taskList(f.store.snapshot())[0]
    assert.equal(row?.title, '补全 README')
  } finally { await f.close() }
})

test('setTitle：非法入参 → invalid_input；任务不存在 → task_not_found；都不抛、不写', async () => {
  const f = await coreFixture()
  try {
    const tasks = new TaskService(f)
    for (const [id, title] of [['', 'x'], [42, 'x'], ['t', 7], ['t', undefined]] as const) {
      const out = await tasks.setTitle(id as never, title as never)
      assert.deepEqual('ok' in out ? [out.ok, out.code] : [], [false, 'invalid_input'], `${String(id)} / ${String(title)}`)
    }
    const missing = await tasks.setTitle('no-such-task', 'x')
    assert.deepEqual('ok' in missing ? [missing.ok, missing.code] : [], [false, 'task_not_found'])
    assert.equal(f.store.list('tasks').length, 0)
  } finally { await f.close() }
})

test('setTitle 与 setFlags 同一任务并发：共用串行链，两次都生效', async () => {
  const f = await coreFixture()
  try {
    const tasks = new TaskService(f)
    const { task } = await tasks.createTask({ goal: 'g', idempotencyKey: 'k-race' })
    const [a, b] = await Promise.all([tasks.setTitle(task.task_id, '改名'), tasks.setFlags(task.task_id, { pinned: true })])
    assert.ok(!('ok' in a) && !('ok' in b))
    const final = tasks.getTask(task.task_id)
    assert.deepEqual([final?.title, final?.pinned], ['改名', true], `丢更新：title=${final?.title} pinned=${final?.pinned}`)
  } finally { await f.close() }
})

test('setTitle 经 CoreStore.put 写入，只写 tasks 一张表', async () => {
  const f = await coreFixture()
  try {
    const { task } = await new TaskService(f).createTask({ goal: 'g', idempotencyKey: 'k-2' })
    const calls: string[] = []
    const store = new Proxy(f.store, { get(target, prop, receiver) { const v = Reflect.get(target, prop, receiver); return prop === 'put' ? (t: string, r: unknown) => { calls.push(t); return (v as (t: string, r: unknown) => Promise<void>).call(target, t, r) } : typeof v === 'function' ? v.bind(target) : v } })
    await new TaskService({ ...f, store } as never).setTitle(task.task_id, '改名')
    assert.deepEqual(calls, ['tasks'])
  } finally { await f.close() }
})
