/**
 * F053（`FR-002` / `DR-001` / `DR-002`；静默失效 #58）—— 作用域的项目：交付、预览、工作目录视图、会话列表与项目主目录锁定的唯一判定。
 *
 * - 有有效任务（#38）→ 任务的 `project_id`（F012 不变）；任务会话从不读 `Room.project_id`（F012 之前可能留有旧值）。
 * - 没有有效任务（独立会话）→ 会话自己的 `Room.project_id`（F053 只在新建独立会话时写、写后不改）。
 */
import { effectiveTaskOf } from './effective-task.ts'
import type { RoomTaskLookup } from './effective-task.ts'
import type { Room, Task } from './model.ts'

export interface ScopeProjectFacts {
  /** 会话 → 现属任务（`store.list('rooms')` 或预建索引）。 */
  readonly rooms: RoomTaskLookup
  readonly roomOf: (roomId: string) => Pick<Room, 'project_id'> | undefined
  readonly taskOf: (taskId: string) => Pick<Task, 'project_id'> | undefined
}

/** 记录（任何带 `room_id` 的）所在作用域的项目 id；无项目返回 undefined。 */
export function projectIdOfScope(x: { readonly room_id: string }, facts: ScopeProjectFacts): string | undefined {
  const taskId = effectiveTaskOf(x, facts.rooms)
  if (taskId !== undefined) return facts.taskOf(taskId)?.project_id
  return facts.roomOf(x.room_id)?.project_id
}

/** 列表形式的事实（领域层批量判定用，如锁定谓词）：按 id 建一次索引。 */
export function scopeProjectFactsOf(rooms: readonly Pick<Room, 'room_id' | 'task_id' | 'project_id'>[], tasks: readonly Pick<Task, 'task_id' | 'project_id'>[]): ScopeProjectFacts {
  const roomById = new Map(rooms.map(r => [r.room_id, r]))
  const taskById = new Map(tasks.map(t => [t.task_id, t]))
  return { rooms, roomOf: id => roomById.get(id), taskOf: id => taskById.get(id) }
}
