/**
 * F011 — 会话面的只读投影（spec `IR-003` / `TR-002`；design §4「orkestProjection」）：会话列表行（`watchRoomList`）与
 * roomView 的生命周期扩展。只读存储、不写状态（system-design §5.4）；任务归属一律按有效任务（Room 现属任务，FR-013）。
 */
import { currentGoalRevision, projectIdOfScope, roomTaskIndexOf, taskApprovalTier } from '@qiaozhi/orkest-core-domain'
import type { ApprovalTier, Dispatch, ExecutionRef, LifecycleEvent, Room, Task } from '@qiaozhi/orkest-core-domain'
import type { CoreStore } from '@qiaozhi/orkest-core-storage'

import { pendingLifecycleOn } from './scope-gate.ts'

type Reader = Pick<CoreStore, 'get' | 'list'>

export interface RoomListRow {
  readonly roomId: string
  readonly title: string
  readonly state: Room['state']
  readonly endReason?: NonNullable<Room['end_reason']>
  readonly createdAt: string
  /** 最近消息 / 派工提交 / 结算的最晚时刻（没有则为创建时刻）。 */
  readonly lastActivityAt: string
  /** 最近一条派工的组合快照（显示名与派工行同口径）；待确认推荐与未确认就作废的推荐不算。 */
  readonly lastCombo?: { readonly comboRef: string; readonly label: string }
  /** 有 pending_start / submitted 的派工。 */
  readonly inFlight: boolean
  /** 至少一个已交付派工的最新执行确实在运行。旧 Host 可省略。 */
  readonly hasRunningExecution?: boolean
  /** 最近一条实际派工的 ID。旧 Host 可省略。 */
  readonly latestDispatchId?: string
  /** 本会话最近三件交付的最新版本。仅摘要，不传路径和正文。旧 Host 可省略。 */
  readonly recentOutputs?: readonly DeliverySummary[]
  /** 有效任务（独立会话没有）。 */
  readonly taskId?: string
  readonly taskTitle?: string
  readonly taskLifecycle?: Task['lifecycle']
  /** 作用域有进行中的生命周期动作。 */
  readonly closing?: { readonly action: string }
  /** F012 DR-005：有效任务所属项目；独立会话没有。 */
  readonly projectId?: string
  readonly projectTitle?: string
  /** BUG-20261012008：会话归档时刻（未归档时缺省）。 */
  readonly archivedAt?: string
  /** F038（DR-002）：会话置顶（缺省 false）。 */
  readonly pinned: boolean
  /** F038（DR-004）：独立会话的审批档（缺省由读取方按标准解读；任务里的会话不写、取任务档）。 */
  readonly approvalTier?: ApprovalTier
  /** F038-CODE-023：任务里的会话随的任务档（独立会话没有；会话头「随任务：<档>」据此显示）。 */
  readonly taskApprovalTier?: ApprovalTier
}

export interface TaskRoomRow {
  readonly roomId: string
  readonly title: string
  readonly state: Room['state']
  readonly endReason?: NonNullable<Room['end_reason']>
  readonly createdAt: string
}

export interface TaskLifecycleSummary {
  readonly lifecycle: Task['lifecycle']
  readonly archivedFrom?: 'open' | 'closed'
  readonly closedAt?: string
  readonly archivedAt?: string
  readonly goalRevision: number
}

export interface RoomLifecycleView {
  readonly lifecycleEvents: readonly LifecycleEvent[]
  readonly taskLifecycle?: TaskLifecycleSummary
  readonly taskRooms: readonly TaskRoomRow[]
  readonly closing?: { readonly action: string }
}

const NEVER_RAN: ReadonlySet<string> = new Set(['rejected', 'expired'])
/** 真的派出去过的派工（待确认推荐、确认前就被拒 / 过期的推荐不算会话里的「最近执行组合」与活动）。 */
const ran = (d: Dispatch): boolean => d.state !== 'proposed' && !(d.recommendation_outcome !== undefined && NEVER_RAN.has(d.recommendation_outcome))
const later = (a: string, b: string | undefined): string => (b !== undefined && b > a ? b : a)
const titleOf = (task: Task): string => task.title ?? (task.goal.split('\n')[0] ?? '').trim()

/** F012 / F053：作用域的项目经 `projectIdOfScope`（#58：有效任务的项目，独立会话取会话自己的项目）；项目记录读不到时只有 id。 */
function projectOf(store: Reader, projectId: string | undefined): { readonly projectId?: string; readonly projectTitle?: string } {
  if (projectId === undefined) return {}
  const title = store.get('projects', projectId)?.title
  return { projectId, ...(title === undefined ? {} : { projectTitle: title }) }
}

function closingOf(store: Reader, roomId: string): { readonly action: string } | undefined {
  const op = pendingLifecycleOn(store, { roomId })
  const action = (op?.intent as { action?: unknown } | undefined)?.action
  return typeof action === 'string' ? { action } : undefined
}

interface DeliverySummary {
  readonly id: string
  readonly title: string
  readonly revision: number
  readonly createdAt: string
}

/** 一次扫描交付引用。按任务和持久引用区分同名文件，跨会话修订只保留最新版本。 */
function deliveriesOf(store: Reader, byRoom: Map<string, Dispatch[]>, index: ReadonlyMap<string, string | undefined>) {
  const dispatchRooms = new Map<string, string>()
  for (const [id, rows] of byRoom) for (const row of rows) dispatchRooms.set(row.dispatch_id, id)
  const latest = new Map<string, { roomId: string; summary: DeliverySummary }>()
  for (const output of store.list('outputs')) {
    if (output.owner_capability !== 'artifact' || !output.dispatch_id) continue
    const roomId = dispatchRooms.get(output.dispatch_id)
    if (!roomId || index.get(roomId) !== output.task_id || (output.room_id && output.room_id !== roomId)) continue
    const match = /^(.+)@(\d+)$/u.exec(output.target_ref)
    if (!match) continue
    const revision = Number(match[2])
    const key = JSON.stringify([output.task_id, match[1]])
    const prev = latest.get(key)?.summary
    if (prev && (prev.revision > revision || (prev.revision === revision && prev.createdAt >= output.created_at))) continue
    latest.set(key, { roomId, summary: { id: output.id, title: output.title, revision, createdAt: output.created_at } })
  }
  const result = new Map<string, DeliverySummary[]>()
  for (const { roomId, summary } of latest.values()) {
    const rows = result.get(roomId) ?? []
    rows.push(summary)
    result.set(roomId, rows)
  }
  for (const rows of result.values()) rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.title.localeCompare(b.title))
  return result
}

/** 会话列表（全部 Room；按最近活动降序）。 */
export function roomListOf(store: Reader): RoomListRow[] {
  const byRoom = new Map<string, Dispatch[]>()
  for (const d of store.list('dispatches')) if (ran(d)) byRoom.set(d.room_id, [...(byRoom.get(d.room_id) ?? []), d])
  const executions = new Map<string, ExecutionRef>()
  for (const e of store.list('executions')) {
    if ((executions.get(e.dispatch_id)?.sequence ?? -1) < e.sequence) executions.set(e.dispatch_id, e)
  }
  const lastMessage = new Map<string, string>()
  for (const m of store.list('messages')) lastMessage.set(m.room_id, later(lastMessage.get(m.room_id) ?? '', m.created_at))
  const tasks = new Map(store.list('tasks').map(t => [t.task_id, t]))
  const index = roomTaskIndexOf(store.list('rooms'))
  const deliveries = deliveriesOf(store, byRoom, index)
  const roomById = new Map(store.list('rooms').map(r => [r.room_id, r]))
  const scope = { rooms: index, roomOf: (id: string) => roomById.get(id), taskOf: (id: string) => tasks.get(id) }
  const rows = store.list('rooms').map((room): RoomListRow => {
    const dispatches = (byRoom.get(room.room_id) ?? []).sort((a, b) => a.created_at.localeCompare(b.created_at) || a.dispatch_id.localeCompare(b.dispatch_id))
    let activity = later(room.created_at, lastMessage.get(room.room_id))
    for (const d of dispatches) activity = later(later(activity, d.submitted_at), d.settled_at)
    const latestDispatch = dispatches.at(-1)
    const last = latestDispatch?.combo_snapshot
    const task = tasks.get(index.get(room.room_id) ?? '')
    const closing = closingOf(store, room.room_id)
    const recentOutputs = deliveries.get(room.room_id)
    return {
      roomId: room.room_id, title: room.title, state: room.state, ...(room.end_reason === undefined ? {} : { endReason: room.end_reason }), createdAt: room.created_at,
      ...(task && recentOutputs ? { recentOutputs: recentOutputs.slice(0, 3) } : {}),
      lastActivityAt: activity, ...(last?.combo_ref === undefined ? {} : { lastCombo: { comboRef: last.combo_ref, label: last.combo_label ?? last.combo_ref } }),
      inFlight: dispatches.some(d => d.state === 'pending_start' || d.state === 'submitted'),
      hasRunningExecution: dispatches.some(d => d.state === 'submitted' && executions.get(d.dispatch_id)?.observed_state === 'running'),
      ...(latestDispatch === undefined ? {} : { latestDispatchId: latestDispatch.dispatch_id }),
      ...(task === undefined ? {} : { taskId: task.task_id, taskTitle: titleOf(task), taskLifecycle: task.lifecycle, taskApprovalTier: taskApprovalTier(task) }),
      ...projectOf(store, projectIdOfScope(room, scope)),
      ...(closing === undefined ? {} : { closing }),
      ...(room.archived_at === undefined ? {} : { archivedAt: room.archived_at }),
      pinned: room.pinned ?? false,
      ...(room.approval_tier === undefined ? {} : { approvalTier: room.approval_tier }),
    }
  })
  return rows.sort((a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt) || a.roomId.localeCompare(b.roomId))
}

/** roomView 的生命周期扩展：本 Room 的事件 + 现属任务的任务级事件（按时间）、任务生命周期摘要、同任务的会话、正在处理的动作。 */
export function roomLifecycleViewOf(store: Reader, roomId: string): RoomLifecycleView {
  const taskId = roomTaskIndexOf(store.list('rooms')).get(roomId)
  const task = taskId === undefined ? undefined : store.get('tasks', taskId)
  const lifecycleEvents = store.list('lifecycle_events')
    .filter(e => e.room_id === roomId || (e.room_id === undefined && taskId !== undefined && e.task_id === taskId))
    .sort((a, b) => a.at.localeCompare(b.at) || a.event_id.localeCompare(b.event_id))
  const taskRooms = taskId === undefined ? [] : store.list('rooms').filter(r => r.task_id === taskId)
    .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.room_id.localeCompare(b.room_id))
    .map((r): TaskRoomRow => ({ roomId: r.room_id, title: r.title, state: r.state, ...(r.end_reason === undefined ? {} : { endReason: r.end_reason }), createdAt: r.created_at }))
  const closing = closingOf(store, roomId)
  return {
    lifecycleEvents, taskRooms, ...(closing === undefined ? {} : { closing }),
    ...(task === undefined ? {} : {
      taskLifecycle: {
        lifecycle: task.lifecycle, ...(task.archived_from === undefined ? {} : { archivedFrom: task.archived_from }), ...(task.closed_at === undefined ? {} : { closedAt: task.closed_at }),
        ...(task.archived_at === undefined ? {} : { archivedAt: task.archived_at }), goalRevision: currentGoalRevision(task),
      },
    }),
  }
}
