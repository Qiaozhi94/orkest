/**
 * F011 T026–T028（`FR-005`–`FR-011`、`UX-003`–`UX-006`；基线 `VS-07` / `VS-08`）——任务面一侧的生命周期纯模型：
 * 会话切换条、任务头 `•••` 菜单、改目标校验、只读输入框。输入只取 roomView 的 F011 扩展（taskRooms / taskLifecycle / closing）。
 * @module @qiaozhi/orkest-core-ui/client/views/task/lifecycle-model
 */
import type { RoomView, Task, TaskLifecycleSummary } from '@qiaozhi/orkest-core-service/types'

import { LIFECYCLE_COPY } from './task-header-model.ts'

const CLOSING_TEXT: Readonly<Record<string, string>> = {
  close: '正在关闭…', archive: '正在归档…', end_room: '正在结束会话…', link_to_task: '正在转成任务…', reopen: '正在重新打开…', restore: '正在恢复…',
}
const closingText = (action: string): string => CLOSING_TEXT[action] ?? '正在处理…'

export interface RoomChip {
  readonly roomId: string
  readonly title: string
  readonly stateText: '活跃' | '已结束'
  readonly active: boolean
  /** 可以「结束会话…」（活跃的会话）；任务不在进行中时置灰并写原因。 */
  readonly endable: boolean
  readonly endDisabledReason?: string
}

export interface RoomSwitch {
  /** 只有一个会话时为空：切换条只给「＋ 新会话」（基线偏差 ③）。 */
  readonly chips: readonly RoomChip[]
  readonly newRoom: { readonly disabled: boolean; readonly why?: string }
}

/** 任务是否接受新会话 / 结束会话：不可写时给原因。 */
function blockedWhy(view: Pick<RoomView, 'taskLifecycle' | 'closing'>): string | undefined {
  if (view.closing !== undefined) return closingText(view.closing.action)
  const lifecycle = view.taskLifecycle?.lifecycle
  return lifecycle === undefined || lifecycle === 'open' ? undefined : `任务${LIFECYCLE_COPY[lifecycle] ?? lifecycle}`
}

export function roomSwitchOf(view: Pick<RoomView, 'taskRooms' | 'taskLifecycle' | 'closing'>, selectedRoomId: string | undefined, draft: boolean): RoomSwitch {
  const rooms = view.taskRooms ?? []
  const why = blockedWhy(view)
  const chips = rooms.length <= 1 ? [] : rooms.map((r): RoomChip => ({
    roomId: r.roomId, title: r.title, stateText: r.state === 'active' ? '活跃' : '已结束', active: !draft && r.roomId === selectedRoomId,
    endable: r.state === 'active', ...(r.state === 'active' && why !== undefined ? { endDisabledReason: '任务不在进行中：会话随任务处理' } : {}),
  }))
  return { chips, newRoom: why !== undefined ? { disabled: true, why } : { disabled: draft } }
}

export type TaskMenuId = 'goal' | 'close' | 'reopen' | 'archive' | 'restore'

export interface TaskMenuEntry {
  readonly id: TaskMenuId
  readonly label: string
  readonly disabled: boolean
}

/** 任务头 `•••`：改目标、关闭任务… / 重新打开、归档… / 恢复（回到…）；正在关闭时全部置灰；不提供删除。 */
export function taskMenuOf(task: TaskLifecycleSummary, closing: boolean): readonly TaskMenuEntry[] {
  const out: TaskMenuEntry[] = [{ id: 'goal', label: '改目标', disabled: closing }]
  if (task.lifecycle === 'open') out.push({ id: 'close', label: '关闭任务…', disabled: closing })
  if (task.lifecycle === 'closed') out.push({ id: 'reopen', label: '重新打开', disabled: closing })
  out.push(task.lifecycle === 'archived'
    ? { id: 'restore', label: `恢复（回到${LIFECYCLE_COPY[task.archivedFrom ?? 'open'] ?? '进行中'}）`, disabled: closing }
    : { id: 'archive', label: '归档…', disabled: closing })
  return out
}

export function goalEditErrorOf(text: string): string | undefined {
  return text.trim() === '' ? '目标不能为空' : undefined
}

export function revisionText(revision: number): string {
  return `第 ${String(revision)} 版`
}

/** 改目标撞 goal_conflict 后取回的最新记录：写明它是第几版、改成了什么；草稿保留，下次保存以它为基线（F011-CODE-007）。 */
export function goalConflictOf(latest: Pick<Task, 'goal' | 'goal_revision'>): string {
  const revision = revisionText(latest.goal_revision ?? 1)
  return `别处已改为${revision}：「${latest.goal}」。你的草稿保留，再次保存将覆盖${revision}。`
}

export interface ComposerLock {
  readonly code: 'closing' | 'task_closed' | 'task_archived' | 'room_ended'
  readonly text: string
}

/** 输入框只读的原因与出路（UX-006）：正在关闭 > 任务已关闭 / 已归档 > 会话已结束。 */
export function composerLockOf(view: Pick<RoomView, 'room' | 'taskLifecycle' | 'closing'>): ComposerLock | undefined {
  if (view.closing !== undefined) return { code: 'closing', text: closingText(view.closing.action) }
  const lifecycle = view.taskLifecycle?.lifecycle
  if (lifecycle === 'closed') return { code: 'task_closed', text: '任务已关闭：重新打开后可继续' }
  if (lifecycle === 'archived') return { code: 'task_archived', text: '任务已归档：恢复后可继续' }
  if (view.room?.state === 'ended') return { code: 'room_ended', text: '会话已结束' }
  return undefined
}
