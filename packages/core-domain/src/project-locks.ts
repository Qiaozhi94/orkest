/**
 * F012（`FR-003` / `FR-004`）—— 任务的项目与项目主目录何时锁定。从派工事实派生，不另存标记。
 *
 * 判定按有效任务（#38）：转成任务前的派工快照上没有 `task_id`，也算这个任务的。交付结果不明的派工可能已交给执行器，
 * 不解锁；交付前就失败的派工没有 `submitted_at`，结算后解除。
 */
import { isDeliveryUnknown } from './delivered.ts'
import { effectiveTaskOf, roomTaskIndexOf } from './effective-task.ts'
import type { Dispatch, Room, Task } from './model.ts'
import { projectIdOfScope, scopeProjectFactsOf } from './project-scope.ts'

export interface ProjectLockFacts {
  readonly dispatches: readonly Dispatch[]
  readonly rooms: readonly Room[]
}

/** 这条派工已经决定了（或可能已经决定了）成员的工作目录。 */
function holdsWorkspace(d: Dispatch): boolean {
  return d.state === 'pending_start' || d.submitted_at !== undefined || isDeliveryUnknown(d)
}

export function taskProjectLocked(facts: ProjectLockFacts, taskId: string): boolean {
  return projectLockedTaskIds(facts).has(taskId)
}

/** 全部已锁定的任务（任务列表投影一次取全，不逐任务扫派工）。 */
export function projectLockedTaskIds(facts: ProjectLockFacts): ReadonlySet<string> {
  const rooms = roomTaskIndexOf(facts.rooms)
  const locked = new Set<string>()
  for (const d of facts.dispatches) {
    if (!holdsWorkspace(d)) continue
    const taskId = effectiveTaskOf(d, rooms)
    if (taskId !== undefined) locked.add(taskId)
  }
  return locked
}

/**
 * 项目下任一作用域已有决定了工作目录的派工，主目录就锁定（原目录已不存在时的解锁由调用方判定，见 F012 FR-003）。
 * 作用域的项目经 {@link projectIdOfScope}（#58）：任务按有效任务，独立会话按会话自己的项目（F053 FR-004）。
 */
export function projectWorkspaceLocked(facts: ProjectLockFacts & { readonly tasks: readonly Task[] }, projectId: string): boolean {
  const scope = scopeProjectFactsOf(facts.rooms, facts.tasks)
  return facts.dispatches.some(d => holdsWorkspace(d) && projectIdOfScope(d, scope) === projectId)
}
