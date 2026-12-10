/**
 * F011 — 任务目标版本（spec `FR-007` / `FR-008` / `DR-003`；design §3「目标版本」、§5「目标版本的冻结」）。
 *
 * - 当前版本 = `tasks.goal_revision`，缺省读作 1（旧任务不回填）；`tasks.goal` 永远是当前版本的正文。
 * - 版本记录写入后不改；第 1 版不入表时由 `tasks.goal` 解读。改目标先补写当前版本（不在表里时）再写 N+1，
 *   所以非当前版本一定在表里——读不到就是读不到，**不**拿当前目标顶替（否则冻结的旧版本被悄悄换成新目标）。
 */
import { goalRevisionIdOf } from './ids.ts'
import type { TaskGoalRevision } from './f011-records.ts'
import type { Task } from './model.ts'

export function currentGoalRevision(task: Pick<Task, 'goal_revision'>): number {
  return task.goal_revision ?? 1
}

const revisionOf = (goals: readonly TaskGoalRevision[], taskId: string, revision: number): TaskGoalRevision | undefined =>
  goals.find(g => g.task_id === taskId && g.revision === revision)

/** 第 `revision` 版的正文；表里没有且不是当前版本 → undefined。 */
export function goalAt(task: Pick<Task, 'task_id' | 'goal' | 'goal_revision'>, goals: readonly TaskGoalRevision[], revision: number): string | undefined {
  const stored = revisionOf(goals, task.task_id, revision)
  if (stored !== undefined) return stored.goal
  return revision === currentGoalRevision(task) ? task.goal : undefined
}

/** 第 1 版正文（同键重放「新建任务」的幂等比对用，FR-008）。 */
export function firstGoalOf(task: Pick<Task, 'task_id' | 'goal' | 'goal_revision'>, goals: readonly TaskGoalRevision[]): string {
  return revisionOf(goals, task.task_id, 1)?.goal ?? task.goal
}

export interface GoalChangePlan {
  /** 要写入的版本记录（按版本号升序）：当前版本不在表里时先补写它，再写新版本。 */
  readonly records: readonly TaskGoalRevision[]
  readonly task: Task
  readonly from: number
  readonly to: number
}

/** 改目标的写入计划（调用方在任务串行链内现读现写，FR-007）。当前版本的 `set_at` 补写为任务最近一次被写入目标的时刻（缺省取创建时刻）。 */
export function planGoalChange(task: Task, goals: readonly TaskGoalRevision[], goal: string, at: string): GoalChangePlan {
  const from = currentGoalRevision(task)
  const to = from + 1
  const records: TaskGoalRevision[] = []
  if (revisionOf(goals, task.task_id, from) === undefined) {
    records.push({ id: goalRevisionIdOf(task.task_id, from), task_id: task.task_id, revision: from, goal: task.goal, set_at: task.created_at })
  }
  records.push({ id: goalRevisionIdOf(task.task_id, to), task_id: task.task_id, revision: to, goal, set_at: at })
  return { records, task: { ...task, goal, goal_revision: to, updated_at: at }, from, to }
}
