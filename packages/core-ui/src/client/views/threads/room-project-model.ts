/**
 * F053 T011（`FR-006`、`IR-003`、`UX-003`）—— 独立会话头项目行与转成任务确认项目说明的纯逻辑（组件见 `room-project-line.tsx`）。
 * 项目取会话列表行的 `projectId / projectTitle`（与左栏同一来源，F053-DOC-004）。
 * @module @qiaozhi/orkest-core-ui/client/views/threads/room-project-model
 */
import type { RoomListRow } from '@qiaozhi/orkest-core-service/types'

export const ROOM_PROJECT_COPY = {
  label: '所属项目',
  unknown: '未知项目',
  /** UX-003：转成任务确认里写明新任务的项目。 */
  convertNote: (title: string): string => `新任务属于项目「${title}」，成员继续在项目的主目录里工作`,
} as const

export interface RoomProjectModel { readonly projectId: string; readonly title: string }

/** 只对属于项目的独立会话给模型；任务会话的项目在任务头显示，这里不给。 */
export function roomProjectOf(row: Pick<RoomListRow, 'taskId' | 'projectId' | 'projectTitle'>): RoomProjectModel | undefined {
  if (row.taskId !== undefined || row.projectId === undefined) return undefined
  return { projectId: row.projectId, title: row.projectTitle ?? ROOM_PROJECT_COPY.unknown }
}
