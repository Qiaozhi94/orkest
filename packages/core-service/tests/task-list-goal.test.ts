/**
 * F038 T007（`IR-003` / `FR-004` / `FR-006` / `AC-004` / `AC-006`；design §3 / §4）—— 任务列表行增 `createdAt` 与完整当前 `goal`：
 * 供客户端全局搜索（标题 + 完整目标）与「创建时间」排序取真实数据；改目标后投影现算即得新目标（随 `watchTaskList` 推送刷新）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { ProjectionService } from '../src/logic.ts'
import { dispatchHarness } from './support/dispatch-harness.ts'

test('TaskListRow 带 createdAt 与完整当前 goal；改目标后投影现算新值、创建时间不变', async () => {
  const h = await dispatchHarness()
  try {
    const p = new ProjectionService({ store: h.f.store, readSessionEvents: async () => [] })
    const before = p.taskList().find(r => r.taskId === h.task.task_id)!
    assert.equal(before.createdAt, h.task.created_at, 'createdAt 取任务创建时刻')
    assert.equal(before.goal, h.task.goal, 'goal 取当前目标正文')

    const multi = '第一行标题\n第二行目标细节'
    await h.f.store.put('tasks', { ...h.task, goal: multi })
    const after = p.taskList().find(r => r.taskId === h.task.task_id)!
    assert.equal(after.goal, multi, '投影反映完整多行目标')
    assert.equal(after.createdAt, h.task.created_at, '创建时间不随改目标变化')
  } finally { await h.f.close() }
})
