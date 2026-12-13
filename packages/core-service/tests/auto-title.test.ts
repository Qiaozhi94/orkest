import assert from 'node:assert/strict'
import { test } from 'node:test'
import { autoTitleService, automaticTitleOf } from '../src/auto-title.ts'
import { TaskService } from '../src/tasks.ts'
import { coreFixture } from './support/core.ts'

test('BUG-20261211007：首轮摘要回写一次、慢响应不覆盖手工改名', async () => {
  const f = await coreFixture()
  try {
    const tasks = new TaskService(f)
    const goal = 'Please create a dashboard summarizing last quarter sales.'
    const one = await tasks.createTask({ goal, idempotencyKey: 'summary' })
    const two = await tasks.createTask({ goal, idempotencyKey: 'manual' })
    let calls = 0
    let submitted: (() => void) | undefined
    const gen = autoTitleService(f.store, {
      routes: async () => ({ routes: [], unlisted: [] }),
      defaultRoute: async () => ({ provider: 'fixture', model: 'fast' }),
      recommend: async () => {
        calls++
        if (calls === 1) return { toolArgs: { title: 'Quarterly sales dashboard' } }
        await new Promise<void>(resolve => { submitted = resolve })
        return { toolArgs: { title: 'Generated text' } }
      },
    }, () => false)
    assert.ok(gen)
    await gen('task', one.task.task_id, goal)
    assert.equal(f.store.get('tasks', one.task.task_id)?.title, 'Quarterly sales dashboard')
    await gen('task', one.task.task_id, goal)
    const pending = gen('task', two.task.task_id, goal)
    while (submitted === undefined) await new Promise(resolve => setTimeout(resolve, 5))
    await tasks.setTitle(two.task.task_id, '手工标题')
    submitted()
    await pending
    assert.equal(f.store.get('tasks', two.task.task_id)?.title, '手工标题')
    assert.equal(calls, 2)
    assert.equal(automaticTitleOf({ title: 'a'.repeat(100) }), undefined)
  } finally { await f.close() }
})
