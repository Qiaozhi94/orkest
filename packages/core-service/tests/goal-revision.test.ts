/**
 * F011 目标版本（`FR-007`、`FR-008`、`AC-007`、`AC-008`；design §3「目标版本」）——服务层。
 *
 * T009：同一幂等键重放「新建任务」按第 1 版目标比对，不因目标已改被误判冲突（spec §3 边界场景）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { goalRevisionIdOf } from '@qiaozhi/orkest-core-domain'

import { ProjectionService, TaskService } from '../src/logic.ts'
import { coreFixture } from './support/core.ts'

test('T009：改目标之后同键重放新建任务——按第 1 版比对，返回同一任务、不误拒；异目标仍拒', async () => {
  const f = await coreFixture()
  try {
    const tasks = new TaskService(f)
    const { task } = await tasks.createTask({ goal: '第一版', idempotencyKey: 'k-1' })
    // 改目标（T019 的 setGoal 写法）：补写第 1 版、写第 2 版、Task 指向第 2 版。
    await f.store.put('task_goals', { id: goalRevisionIdOf(task.task_id, 1), task_id: task.task_id, revision: 1, goal: '第一版', set_at: task.created_at })
    await f.store.put('task_goals', { id: goalRevisionIdOf(task.task_id, 2), task_id: task.task_id, revision: 2, goal: '第二版', set_at: f.now() })
    await f.store.put('tasks', { ...task, goal: '第二版', goal_revision: 2 })
    const again = await tasks.createTask({ goal: '第一版', idempotencyKey: 'k-1' })
    assert.equal(again.task.task_id, task.task_id)
    assert.equal(again.task.goal, '第二版', '已改的目标不被重放改回')
    await assert.rejects(tasks.createTask({ goal: '第二版', idempotencyKey: 'k-1' }), /idempotency/, '比的是第 1 版，不是当前目标')
  } finally { await f.close() }
})

// ---------------------------------------------------------------- T019：setGoal 与 goalText

test('T019 改目标：期望版本相符才写——旧版本保留、Task 指向新版本、事件 goal_changed{from,to}；版本不符 goal_conflict；空目标 / 不存在拒绝', async () => {
  const f = await coreFixture()
  try {
    const tasks = new TaskService(f)
    const { task } = await tasks.createTask({ goal: '第一版', idempotencyKey: 'k-1' })
    assert.equal((await tasks.setGoal(task.task_id, '  ', 1) as { code?: string }).code, 'invalid_input')
    assert.equal((await tasks.setGoal('tsk_missing', '新', 1) as { code?: string }).code, 'task_not_found')
    const v2 = await tasks.setGoal(task.task_id, '第二版', 1)
    assert.ok(!('code' in v2), JSON.stringify(v2))
    assert.deepEqual([v2.goal, v2.goal_revision], ['第二版', 2])
    assert.deepEqual(f.store.list('task_goals').map(g => [g.revision, g.goal]).sort(), [[1, '第一版'], [2, '第二版']])
    assert.equal((await tasks.setGoal(task.task_id, '抢先的第三版', 1) as { code?: string }).code, 'goal_conflict', '期望版本 1 已过期')
    const v3 = await tasks.setGoal(task.task_id, '第三版', 2)
    assert.ok(!('code' in v3) && v3.goal_revision === 3)
    const events = f.store.list('lifecycle_events').filter(e => e.kind === 'goal_changed').map(e => [e.task_id, e.detail.from, e.detail.to]).sort()
    assert.deepEqual(events, [[task.task_id, 1, 2], [task.task_id, 2, 3]])
  } finally { await f.close() }
})

test('T019 goalText：按 (task, revision) 给正文与写入时刻；旧任务的第 1 版由 tasks.goal 解读；不存在的版本拒绝', async () => {
  const f = await coreFixture()
  try {
    const tasks = new TaskService(f)
    const projection = new ProjectionService({ store: f.store, readSessionEvents: async () => [] })
    const { task } = await tasks.createTask({ goal: '第一版', idempotencyKey: 'k-1' })
    assert.deepEqual(projection.goalText(task.task_id, 1), { goal: '第一版', setAt: task.created_at })
    f.tick()
    await tasks.setGoal(task.task_id, '第二版', 1)
    assert.equal((projection.goalText(task.task_id, 1) as { goal: string }).goal, '第一版')
    assert.equal((projection.goalText(task.task_id, 2) as { goal: string }).goal, '第二版')
    assert.equal((projection.goalText(task.task_id, 5) as { code?: string }).code, 'invalid_input')
    assert.equal((projection.goalText('tsk_missing', 1) as { code?: string }).code, 'task_not_found')
  } finally { await f.close() }
})

// ---------------------------------------------------------------- F011-CODE-001：改目标的逐写中断

test('F011-CODE-001：第 N+1 版已写、指针未推进就崩溃——同正文重试续完原请求（指针与事件补齐）；异正文先续完原请求再返回 goal_conflict，同一版本号不出现两份正文', async () => {
  const f = await coreFixture()
  try {
    const tasks = new TaskService(f)
    const { task } = await tasks.createTask({ goal: '第一版', idempotencyKey: 'k-1' })
    // 模拟崩溃：补写第 1 版、写了第 2 版记录（A），Task 指针与事件都没写
    await f.store.put('task_goals', { id: goalRevisionIdOf(task.task_id, 1), task_id: task.task_id, revision: 1, goal: '第一版', set_at: task.created_at })
    await f.store.put('task_goals', { id: goalRevisionIdOf(task.task_id, 2), task_id: task.task_id, revision: 2, goal: '第二版 A', set_at: f.now() })
    const other = await tasks.setGoal(task.task_id, '第二版 B', 1)
    assert.equal((other as { code?: string }).code, 'goal_conflict', '异正文：原请求先续完，本次按版本冲突拒绝')
    const after = tasks.getTask(task.task_id)
    assert.equal(after?.goal, '第二版 A', 'Task 指针续到原请求的正文')
    assert.equal(after?.goal_revision, 2)
    const v2 = f.store.list('task_goals').filter(g => g.task_id === task.task_id && g.revision === 2)
    assert.deepEqual(v2.map(g => g.goal), ['第二版 A'], '第 2 版只有一份正文')
    assert.equal(f.store.list('lifecycle_events').filter(e => e.kind === 'goal_changed' && e.task_id === task.task_id).length, 1, '补写了修改事件')
    // 同正文重试（另一个任务，同样的崩溃形状）
    const { task: t2 } = await tasks.createTask({ goal: '甲', idempotencyKey: 'k-2' })
    await f.store.put('task_goals', { id: goalRevisionIdOf(t2.task_id, 2), task_id: t2.task_id, revision: 2, goal: '乙', set_at: f.now() })
    const same = await tasks.setGoal(t2.task_id, '乙', 1)
    assert.ok(!('code' in same), JSON.stringify(same))
    assert.equal((same as { goal_revision?: number }).goal_revision, 2, '同正文：续完原请求，不再占第 3 版')
  } finally { await f.close() }
})

test('F011-CODE-001：指针已推进、事件未写就崩溃——同正文重试与启动续做都补写 goal_changed 事件', async () => {
  const f = await coreFixture()
  try {
    const tasks = new TaskService(f)
    const { task } = await tasks.createTask({ goal: '第一版', idempotencyKey: 'k-1' })
    await f.store.put('task_goals', { id: goalRevisionIdOf(task.task_id, 1), task_id: task.task_id, revision: 1, goal: '第一版', set_at: task.created_at })
    await f.store.put('task_goals', { id: goalRevisionIdOf(task.task_id, 2), task_id: task.task_id, revision: 2, goal: '第二版', set_at: f.now() })
    await f.store.put('tasks', { ...task, goal: '第二版', goal_revision: 2 })
    const events = () => f.store.list('lifecycle_events').filter(e => e.kind === 'goal_changed' && e.task_id === task.task_id)
    assert.equal(events().length, 0)
    await tasks.healGoalEvents()
    assert.equal(events().length, 1, '启动续做补写事件')
    assert.deepEqual(events()[0]?.detail, { from: 1, to: 2 })
    await tasks.healGoalEvents()
    assert.equal(events().length, 1, '补写幂等')
  } finally { await f.close() }
})
