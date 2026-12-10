/**
 * F011 T009（`FR-007`、`FR-008`、`DR-003`、`DR-005`、`AC-007`、`AC-008`；design §3「目标版本」）——
 * 当前版本缺省读作 1；按 (task, revision) 取正文（表里没有第 N 版而 N 为当前版本时读 `tasks.goal`）；第 1 版供幂等比对；
 * 改目标的写入计划：先补写当前版本（不在表里时）再写 N+1，Task 的 goal / goal_revision 指向新版本；旧版本保留不改。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { currentGoalRevision, firstGoalOf, goalAt, goalRevisionIdOf, planGoalChange } from '../src/index.ts'
import type { Task, TaskGoalRevision } from '../src/index.ts'

const AT = '2026-10-12T10:00:00.000Z'
const LATER = '2026-10-12T11:00:00.000Z'
const TASK: Task = { task_id: 'T', goal: '第一版目标', lifecycle: 'open', work_state: 'idle', pinned: false, starred: false, created_at: AT, updated_at: AT }
const rev = (revision: number, goal: string, task_id = 'T'): TaskGoalRevision => ({ id: goalRevisionIdOf(task_id, revision), task_id, revision, goal, set_at: AT })

test('当前版本：goal_revision 缺省读作 1', () => {
  assert.equal(currentGoalRevision(TASK), 1)
  assert.equal(currentGoalRevision({ ...TASK, goal_revision: 3 }), 3)
})

test('按版本取正文：表里有就取表；第 1 版未入表时读 tasks.goal；读不到给 undefined（不退回当前目标）', () => {
  assert.equal(goalAt(TASK, [], 1), '第一版目标', '旧任务第 1 版由 tasks.goal 解读')
  const changed: Task = { ...TASK, goal: '第二版目标', goal_revision: 2 }
  const goals = [rev(1, '第一版目标'), rev(2, '第二版目标'), rev(1, '别的任务', 'OTHER')]
  assert.equal(goalAt(changed, goals, 1), '第一版目标')
  assert.equal(goalAt(changed, goals, 2), '第二版目标')
  assert.equal(goalAt(changed, [rev(1, '第一版目标')], 2), '第二版目标', '当前版本未入表时读 tasks.goal')
  assert.equal(goalAt(changed, goals, 3), undefined)
  assert.equal(goalAt({ ...changed, goal_revision: 3, goal: '第三版' }, [rev(1, 'x')], 2), undefined, '非当前版本又不在表里 → 读不到，不拿当前目标顶替')
})

test('第 1 版（幂等比对用）：表里有 revision 1 取它，否则取 tasks.goal', () => {
  assert.equal(firstGoalOf(TASK, []), '第一版目标')
  assert.equal(firstGoalOf({ ...TASK, goal: '改过了', goal_revision: 2 }, [rev(1, '第一版目标'), rev(2, '改过了')]), '第一版目标')
})

test('改目标的写入计划：首次改先补写第 1 版、再写第 2 版；Task 指向新版本；再改只写 N+1', () => {
  const first = planGoalChange(TASK, [], '第二版目标', LATER)
  assert.deepEqual(first.records, [
    { id: goalRevisionIdOf('T', 1), task_id: 'T', revision: 1, goal: '第一版目标', set_at: AT },
    { id: goalRevisionIdOf('T', 2), task_id: 'T', revision: 2, goal: '第二版目标', set_at: LATER },
  ])
  assert.deepEqual([first.task.goal, first.task.goal_revision, first.task.updated_at, first.from, first.to], ['第二版目标', 2, LATER, 1, 2])
  const second = planGoalChange(first.task, first.records, '第三版', LATER)
  assert.deepEqual(second.records.map(r => [r.revision, r.goal]), [[3, '第三版']], '当前版本已在表里，不重复补写')
  assert.deepEqual([second.from, second.to], [2, 3])
})
