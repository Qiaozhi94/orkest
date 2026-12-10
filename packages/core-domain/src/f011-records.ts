/**
 * F011 — 任务目标版本与生命周期事件（spec `DR-003` / `DR-006` / `TR-001`；design §3）。
 *
 * - `task_goals`：一版一条、写入后不改；第 1 版不入表时由 `tasks.goal`（`goal_revision` 缺省）解读，旧任务不回填。
 * - `lifecycle_events`：一个生命周期动作一条（TR-001），供 Room 时间线与审计读取；作废原因只记在事件里（DOC-013）。
 */
import type { RoomEndReason } from './model.ts'

export const LIFECYCLE_EVENT_KINDS = [
  'goal_changed', 'task_closed', 'task_reopened', 'task_archived', 'task_restored', 'room_ended', 'room_reopened', 'room_linked',
] as const
export type LifecycleEventKind = (typeof LIFECYCLE_EVENT_KINDS)[number]

export const ROOM_END_REASONS = ['user', 'task_lifecycle'] as const satisfies readonly RoomEndReason[]

/** 目标的一个版本。主键 `goalRevisionIdOf(task_id, revision)`（确定性、path-safe）。 */
export interface TaskGoalRevision {
  readonly id: string
  readonly task_id: string
  readonly revision: number
  readonly goal: string
  readonly set_at: string
}

/** 事件细节：按 kind 取用，全部 optional。 */
export interface LifecycleEventDetail {
  /** `goal_changed`：旧 / 新版本号。 */
  readonly from?: number
  readonly to?: number
  /** `task_closed` / `task_archived` / `room_ended`：先停再关时被停止的派工、作废的推荐与排期。 */
  readonly stopped?: readonly string[]
  readonly voided?: readonly string[]
  /** `room_ended`：结束原因。 */
  readonly reason?: RoomEndReason
  /** `room_linked`：关联到的任务。 */
  readonly task_id?: string
  /** `task_archived`：归档前的状态；`task_restored`：恢复到的状态。 */
  readonly lifecycle?: 'open' | 'closed'
  /** 随任务结束 / 恢复的会话（`task_closed` / `task_archived` / `task_reopened` / `task_restored`）。 */
  readonly room_ids?: readonly string[]
}

export interface LifecycleEvent {
  /** `lifecycleEventIdOf(op_id, seq)`。 */
  readonly event_id: string
  readonly kind: LifecycleEventKind
  readonly task_id?: string
  readonly room_id?: string
  /** v0.1 只有本机用户记 `user`；随任务结束 / 恢复的会话记 `system`。 */
  readonly actor: 'user' | 'system'
  readonly at: string
  readonly detail: LifecycleEventDetail
}
