/**
 * F009 T014 — 任务头模型（spec FR-008）：编号（仅 `key` 存在时）· 标题 · 生命周期与列表状态 · 创建时间。
 * 不含标签（归 F013）；项目单独一段（{@link taskProjectOf}，F012 `UX-004`）。创建时间取主 Room 的 `created_at`：
 * F003 `createTask` 用同一时刻写 Task 与主 Room，任务列表行不带创建时间，不为此再扩投影。
 * @module @qiaozhi/orkest-core-ui/client/views/task/task-header-model
 */
import type { Room, TaskListRow } from '@qiaozhi/orkest-core-service/types'

import { TASK_STATUS_COPY } from '../../copy.ts'

export const LIFECYCLE_COPY: Readonly<Record<string, string>> = { open: '进行中', closed: '已关闭', archived: '已归档' }

export interface TaskHeaderModel {
  readonly key?: string
  readonly title: string
  readonly status: string
  readonly lifecycle: string
  readonly createdText?: string
}

const pad = (n: number): string => String(n).padStart(2, '0')

/** `MM-DD HH:mm:ss`（到秒，BUG-20260927004）；任务头与会话头共用（BUG-20261017007）。读不出日期时原样返回。 */
export function stampTextOf(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

function createdTextOf(iso: string): string {
  return `创建 ${stampTextOf(iso)}`
}

export function taskHeaderOf(row: TaskListRow, room: Room | null | undefined): TaskHeaderModel {
  return {
    ...(row.key === undefined || row.key.length === 0 ? {} : { key: row.key }),
    title: row.title,
    status: TASK_STATUS_COPY[row.status] ?? row.status,
    lifecycle: LIFECYCLE_COPY[row.lifecycle] ?? row.lifecycle,
    ...(room?.created_at === undefined ? {} : { createdText: createdTextOf(room.created_at) }),
  }
}

/** BUG-20261017017：任务头状态行——进行中时只写执行状态（不写「进行中 · 已完成」）；关闭 / 归档时生命周期在前。 */
export function headerStatusTextOf(h: Pick<TaskHeaderModel, 'lifecycle' | 'status'>): string {
  return h.lifecycle === LIFECYCLE_COPY.open ? h.status : `${h.lifecycle} · ${h.status}`
}

export const TASK_PROJECT_COPY = {
  none: '未归属项目',
  unknown: '未知项目',
  locked: '任务已开始工作，所属项目不能再更换',
  change: '更换项目',
  clear: '不归属项目',
  unavailable: '项目服务未就绪',
} as const

export interface TaskProjectModel {
  readonly projectId?: string
  readonly text: string
  /** 锁定与否只来自服务端派生（`projectLocked`，判定见 `FR-004`）。 */
  readonly locked: boolean
}

export function taskProjectOf(row: Pick<TaskListRow, 'projectId' | 'projectTitle' | 'projectLocked'>): TaskProjectModel {
  return {
    ...(row.projectId === undefined ? {} : { projectId: row.projectId }),
    text: row.projectId === undefined ? TASK_PROJECT_COPY.none : row.projectTitle ?? TASK_PROJECT_COPY.unknown,
    locked: row.projectLocked === true,
  }
}
