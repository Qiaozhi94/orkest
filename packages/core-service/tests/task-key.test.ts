/**
 * F013 T013（`FR-003`、`DR-001`、`AC-002`；design §3「全局编号链」「写入点与取锁顺序」；文档检视 F013-DOC-006）—— 任务编号。
 *
 * - 新建任务（`createTask` / `startTask` 共用 `createOnce`）与转成任务都在各自的任务链内再进**全局编号链**取号，
 *   取号与任务记录 `putIfAbsent` 同一步完成；
 * - 幂等命中（同键重放）不取号，编号不变；
 * - 两个不同幂等键并发新建、并发转成任务、新建与转成任务并发，编号都不重复；
 * - 改前缀只影响之后新建的任务，已有任务不回填；前缀在编号链内现读。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { parseTaskKey } from '@qiaozhi/orkest-core-domain'
import type { Task } from '@qiaozhi/orkest-core-domain'

import { serializeTaskKey } from '../src/task-writes.ts'
import { TaskService } from '../src/tasks.ts'
import { coreFixture } from './support/core.ts'
import { lifecycleHarness, ok } from './support/lifecycle-harness.ts'

const keysOf = (tasks: readonly Task[]): string[] => tasks.map(t => t.key).filter((k): k is string => k !== undefined).sort()

test('新建任务按「前缀-序号」顺序编号；同键重放不取号、编号不变', async () => {
  const f = await coreFixture()
  try {
    const tasks = new TaskService(f)
    const a = await tasks.createTask({ goal: '一', idempotencyKey: 'k-1' })
    const b = await tasks.createTask({ goal: '二', idempotencyKey: 'k-2' })
    assert.deepEqual([a.task.key, b.task.key], ['ATL-1', 'ATL-2'], '缺省前缀 ATL')
    const again = await tasks.createTask({ goal: '一', idempotencyKey: 'k-1' })
    assert.equal(again.task.key, 'ATL-1', '重放返回原编号')
    const c = await tasks.createTask({ goal: '三', idempotencyKey: 'k-3' })
    assert.equal(c.task.key, 'ATL-3', '重放没有占号')
  } finally { await f.close() }
})

test('改前缀只影响之后新建的任务：已有任务不回填；新前缀从 1 起；改回旧前缀接着旧序号', async () => {
  const f = await coreFixture()
  try {
    let prefix = 'ATL'
    const tasks = new TaskService({ ...f, keyPrefix: () => prefix })
    const first = await tasks.createTask({ goal: '一', idempotencyKey: 'k-1' })
    prefix = 'WEB'
    const second = await tasks.createTask({ goal: '二', idempotencyKey: 'k-2' })
    assert.deepEqual([second.task.key, tasks.getTask(first.task.task_id)?.key], ['WEB-1', 'ATL-1'], '旧任务的编号不变')
    prefix = 'ATL'
    assert.equal((await tasks.createTask({ goal: '三', idempotencyKey: 'k-3' })).task.key, 'ATL-2')
    prefix = 'atl'
    assert.equal((await tasks.createTask({ goal: '四', idempotencyKey: 'k-4' })).task.key, 'atl-1', '前缀区分大小写')
  } finally { await f.close() }
})

test('历史任务没有编号：不回填，也不占序号', async () => {
  const f = await coreFixture()
  try {
    const tasks = new TaskService(f)
    const old = await tasks.createTask({ goal: '旧', idempotencyKey: 'k-old' })
    const { key: _k, ...withoutKey } = old.task
    await f.store.put('tasks', withoutKey)
    const fresh = await tasks.createTask({ goal: '新', idempotencyKey: 'k-new' })
    assert.equal(fresh.task.key, 'ATL-1')
    assert.equal(tasks.getTask(old.task.task_id)?.key, undefined, '不回填')
  } finally { await f.close() }
})

test('两个不同幂等键并发新建：编号不重复（全局编号链，不按任务 id 分链）', async () => {
  const f = await coreFixture()
  try {
    const tasks = new TaskService(f)
    const made = await Promise.all(Array.from({ length: 6 }, (_, i) => tasks.createTask({ goal: `目标 ${String(i)}`, idempotencyKey: `c-${String(i)}` })))
    const keys = made.map(m => m.task.key)
    assert.equal(new Set(keys).size, 6, `不重号：${JSON.stringify(keys)}`)
    assert.deepEqual(keys.map(k => parseTaskKey(k ?? '')?.seq).sort(), [1, 2, 3, 4, 5, 6])
  } finally { await f.close() }
})

test('前缀在编号链内现读：排在链后面的新建读到的是轮到它时的前缀', async () => {
  const f = await coreFixture()
  try {
    let prefix = 'ATL'
    const tasks = new TaskService({ ...f, keyPrefix: () => prefix })
    let release: () => void = () => undefined
    const gate = new Promise<void>(resolve => { release = resolve })
    const held = serializeTaskKey(f.store, () => gate)
    const pending = tasks.createTask({ goal: '一', idempotencyKey: 'k-1' })
    prefix = 'WEB'
    release()
    await held
    assert.equal((await pending).task.key, 'WEB-1')
  } finally { await f.close() }
})

test('转成任务取号；两个独立会话并发转成任务、与新建任务并发，编号都不重复；同键重放编号不变', async () => {
  const x = await lifecycleHarness()
  try {
    await x.addRoom('S', {}, true)
    await x.addRoom('T', {}, true)
    const tasks = new TaskService(x.h.f)
    const [s, t, n] = await Promise.all([
      x.lifecycle.linkToNewTask({ roomId: 'S', goal: '会话 S 转任务', idempotencyKey: 'l-s' }),
      x.lifecycle.linkToNewTask({ roomId: 'T', goal: '会话 T 转任务', idempotencyKey: 'l-t' }),
      tasks.createTask({ goal: '新建', idempotencyKey: 'k-n' }),
    ])
    const linked = [ok(s).task.key, ok(t).task.key, n.task.key]
    assert.ok(linked.every(k => k !== undefined && /^ATL-\d+$/u.test(k)), JSON.stringify(linked))
    assert.equal(new Set(linked).size, 3, `不重号：${JSON.stringify(linked)}`)
    const replay = ok(await x.lifecycle.linkToNewTask({ roomId: 'S', goal: '会话 S 转任务', idempotencyKey: 'l-s' }))
    assert.equal(replay.task.key, ok(s).task.key)
    const all = keysOf(x.h.f.store.list('tasks'))
    assert.equal(new Set(all).size, all.length, `全部任务（含测试台经 createTask 建的那个）不重号：${JSON.stringify(all)}`)
  } finally { await x.h.f.close() }
})

test('转成任务读前缀：生命周期服务带的前缀生效', async () => {
  const x = await lifecycleHarness({ keyPrefix: () => 'OPS' })
  try {
    await x.addRoom('S', {}, true)
    const { task } = ok(await x.lifecycle.linkToNewTask({ roomId: 'S', goal: '转任务', idempotencyKey: 'l-1' }))
    assert.equal(task.key, 'OPS-1')
  } finally { await x.h.f.close() }
})
