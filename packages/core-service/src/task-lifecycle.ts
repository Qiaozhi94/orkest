/**
 * F011 — 任务生命周期动作（spec `FR-009`–`FR-011`、`DR-002` / `DR-004`；design §5「关闭 / 从 open 归档阶段」「重新打开 / 恢复阶段」）。
 *
 * 关闭 / 归档：`closing`（先停再关，wind-down.ts）→ `commit_task`（任务链内现读现写 lifecycle / closed_at / archived_*）→
 * `commit_rooms`（目标集合在进入 commit_task 前一次算定：该任务当时全部 active Room；逐个在 Room 链内写 ended +
 * end_reason = task_lifecycle）→ `commit_adoption`（仅关闭：有效任务内无决定性事件的已结算派工判 adopted）→ `commit_events`。
 * 从 closed 归档没有活跃会话，目标集合为空。
 * 重新打开 / 恢复：`commit_task` → 最终 lifecycle 为 open 时 `commit_rooms`（恢复集合 = 该任务全部 end_reason = task_lifecycle
 * 的 Room，不比时间：这种原因只由关闭 / 从 open 归档写入，而任务非 open 期间不能结束会话；user 结束的永不触及）→ `commit_events`。
 * 全部经 lifecycle-ops.ts 驱动：同键先查、相交作用域至多一个 pending、目标集合先存后写、门开后续做。
 */
import type { Operation, Room, Task } from '@qiaozhi/orkest-core-domain'
import type { CoreStore } from '@qiaozhi/orkest-core-storage'

import type { Rejection } from './dispatch-types.ts'
import { writeEvents } from './lifecycle-events.ts'
import type { LifecycleHandler, LifecycleIntent, LifecycleOps, LifecycleTargets } from './lifecycle-ops.ts'
import { reject } from './rejection.ts'
import { serializeRoomWrite, serializeTaskWrite } from './task-writes.ts'
import type { WindDown, WindDownPreview, WindDownTargets } from './wind-down.ts'

export type TaskAction = 'close' | 'archive' | 'reopen' | 'restore'

export interface TaskLifecycleDeps {
  readonly store: CoreStore
  readonly now: () => string
  readonly ops: LifecycleOps
  readonly wind: WindDown
  /** 关闭的 commit_adoption：以关闭时刻判该任务（有效任务）的采纳。 */
  readonly adoptOnClose: (taskId: string, closedAt: string) => Promise<unknown>
  /** 失败操作 → 结构化拒绝（lifecycle-service.ts）。 */
  readonly rejectionOf: (outcome: string | undefined) => Rejection
}

const P = { closing: 'closing', task: 'commit_task', rooms: 'commit_rooms', adoption: 'commit_adoption', events: 'commit_events' } as const

const windTargetsOf = (t: LifecycleTargets | undefined): WindDownTargets => ({ inFlight: t?.inFlight ?? [], proposals: t?.proposals ?? [], schedules: t?.schedules ?? [] })

export class TaskLifecycle {
  readonly #deps: TaskLifecycleDeps

  constructor(deps: TaskLifecycleDeps) {
    this.#deps = deps
    deps.ops.register('close', this.#windDownHandler('close'))
    deps.ops.register('archive', this.#windDownHandler('archive'))
    deps.ops.register('reopen', this.#restoreHandler('reopen'))
    deps.ops.register('restore', this.#restoreHandler('restore'))
  }

  /** 先停再关的预览（任务作用域；动作须是当前状态的合法转移）。 */
  async preview(taskId: string, action: 'close' | 'archive'): Promise<WindDownPreview | Rejection> {
    const refused = this.#transition(taskId, action)
    return refused ?? this.#deps.wind.preview({ taskId })
  }

  closeTask(input: { readonly taskId: string; readonly fingerprint: string; readonly idempotencyKey: string }): Promise<Task | Rejection> {
    return this.#windDown('close', input)
  }

  archiveTask(input: { readonly taskId: string; readonly fingerprint: string; readonly idempotencyKey: string }): Promise<Task | Rejection> {
    return this.#windDown('archive', input)
  }

  reopenTask(input: { readonly taskId: string; readonly idempotencyKey: string }): Promise<Task | Rejection> {
    return this.#finish(input.taskId, this.#deps.ops.start({
      action: 'reopen', scope: { taskId: input.taskId }, request: { taskId: input.taskId }, key: input.idempotencyKey, admit: () => this.#transition(input.taskId, 'reopen'),
    }))
  }

  restoreTask(input: { readonly taskId: string; readonly idempotencyKey: string }): Promise<Task | Rejection> {
    return this.#finish(input.taskId, this.#deps.ops.start({
      action: 'restore', scope: { taskId: input.taskId }, request: { taskId: input.taskId }, key: input.idempotencyKey, admit: () => this.#transition(input.taskId, 'restore'),
    }))
  }

  #windDown(action: 'close' | 'archive', input: { readonly taskId: string; readonly fingerprint: string; readonly idempotencyKey: string }): Promise<Task | Rejection> {
    const scope = { taskId: input.taskId }
    return this.#finish(input.taskId, this.#deps.ops.start({
      action, scope, request: { taskId: input.taskId }, key: input.idempotencyKey,
      admit: () => this.#transition(input.taskId, action)
        ?? (this.#deps.wind.fingerprint(scope) === input.fingerprint ? undefined : reject('scope_changed', '在跑的成员或待确认推荐有变化：请重新确认')),
      targets: () => ({ ...this.#deps.wind.targetsOf(scope), from: [this.#deps.store.get('tasks', input.taskId)?.lifecycle ?? 'open'] }),
    }))
  }

  /** 状态转移是否合法（spec §5）：关闭只从 open；归档从 open / closed；重新打开只从 closed；恢复只从 archived。 */
  #transition(taskId: string, action: TaskAction): Rejection | undefined {
    const task = this.#deps.store.get('tasks', taskId)
    if (task === undefined) return reject('task_not_found', `任务不存在：${taskId}`)
    const allowed: Readonly<Record<TaskAction, readonly Task['lifecycle'][]>> = { close: ['open'], archive: ['open', 'closed'], reopen: ['closed'], restore: ['archived'] }
    return allowed[action].includes(task.lifecycle) ? undefined : reject('invalid_transition', `任务当前是 ${task.lifecycle}，不能${ACTION_TEXT[action]}`)
  }

  async #finish(taskId: string, started: Promise<Operation | Rejection>): Promise<Task | Rejection> {
    const op = await started
    if ('code' in op) return op
    if (op.state === 'failed') return this.#deps.rejectionOf(op.outcome)
    return this.#deps.store.get('tasks', taskId) ?? reject('task_not_found', `任务不存在：${taskId}`)
  }

  #activeRooms(taskId: string): string[] {
    return this.#deps.store.list('rooms').filter(r => r.task_id === taskId && r.state === 'active').map(r => r.room_id).sort()
  }

  #windDownHandler(action: 'close' | 'archive'): LifecycleHandler {
    const { store, now } = this.#deps
    return {
      first: P.closing,
      run: async (phase, op, intent) => {
        const taskId = intent.scope.taskId ?? ''
        const from = (intent.targets?.from?.[0] ?? 'open') as 'open' | 'closed'
        if (phase === P.closing) {
          const r = await this.#deps.wind.close({ scope: intent.scope, targets: windTargetsOf(intent.targets) })
          if ('fail' in r) return r
          return { next: P.task, targets: { rooms: from === 'closed' ? [] : this.#activeRooms(taskId) } }
        }
        if (phase === P.task) {
          await serializeTaskWrite(store, taskId, async () => {
            const task = store.get('tasks', taskId)
            if (task === undefined || task.lifecycle === (action === 'close' ? 'closed' : 'archived')) return
            const at = now()
            await store.put('tasks', action === 'close'
              ? { ...task, lifecycle: 'closed', closed_at: at, updated_at: at }
              : { ...task, lifecycle: 'archived', archived_from: from, archived_at: at, updated_at: at })
          })
          return { next: P.rooms }
        }
        if (phase === P.rooms) {
          for (const roomId of intent.targets?.rooms ?? []) await this.#endRoom(roomId)
          return { next: action === 'close' ? P.adoption : P.events }
        }
        if (phase === P.adoption) {
          const closedAt = store.get('tasks', taskId)?.closed_at
          if (closedAt !== undefined) await this.#deps.adoptOnClose(taskId, closedAt)
          return { next: P.events }
        }
        const rooms = intent.targets?.rooms ?? []
        const stopped = intent.targets?.inFlight ?? []
        const voided = [...(intent.targets?.proposals ?? []), ...(intent.targets?.schedules ?? [])]
        await writeEvents(store, op.operation_id, now(), [
          { kind: action === 'close' ? 'task_closed' : 'task_archived', task_id: taskId, actor: 'user', detail: { stopped, voided, room_ids: rooms, ...(action === 'archive' ? { lifecycle: from } : {}) } },
          ...rooms.map(roomId => ({ kind: 'room_ended' as const, task_id: taskId, room_id: roomId, actor: 'system' as const, detail: { reason: 'task_lifecycle' as const } })),
        ])
        return { done: true }
      },
    }
  }

  #restoreHandler(action: 'reopen' | 'restore'): LifecycleHandler {
    const { store, now } = this.#deps
    return {
      first: P.task,
      run: async (phase, op, intent: LifecycleIntent) => {
        const taskId = intent.scope.taskId ?? ''
        if (phase === P.task) {
          await serializeTaskWrite(store, taskId, async () => {
            const task = store.get('tasks', taskId)
            if (task === undefined || task.lifecycle !== (action === 'reopen' ? 'closed' : 'archived')) return
            const { archived_from: from, ...rest } = task
            await store.put('tasks', { ...rest, lifecycle: action === 'reopen' ? 'open' : from ?? 'open', updated_at: now() })
          })
          // 仅当最终为 open 时恢复；集合在进入 commit_rooms 前写进 intent.targets。
          const open = store.get('tasks', taskId)?.lifecycle === 'open'
          const rooms = open ? store.list('rooms').filter(r => r.task_id === taskId && r.state === 'ended' && r.end_reason === 'task_lifecycle').map(r => r.room_id).sort() : []
          return { next: P.rooms, targets: { rooms } }
        }
        if (phase === P.rooms) {
          for (const roomId of intent.targets?.rooms ?? []) await this.#reviveRoom(roomId)
          return { next: P.events }
        }
        const rooms = intent.targets?.rooms ?? []
        const lifecycle = store.get('tasks', taskId)?.lifecycle
        await writeEvents(store, op.operation_id, now(), [
          { kind: action === 'reopen' ? 'task_reopened' : 'task_restored', task_id: taskId, actor: 'user', detail: { room_ids: rooms, ...(lifecycle === 'open' || lifecycle === 'closed' ? { lifecycle } : {}) } },
          ...rooms.map(roomId => ({ kind: 'room_reopened' as const, task_id: taskId, room_id: roomId, actor: 'system' as const, detail: {} })),
        ])
        return { done: true }
      },
    }
  }

  /** 随任务结束一个会话（Room 链内现读现写；已结束的不动——用户结束的保持 user）。 */
  async #endRoom(roomId: string): Promise<void> {
    const { store, now } = this.#deps
    await serializeRoomWrite(store, roomId, async () => {
      const room = store.get('rooms', roomId)
      if (room === undefined || room.state !== 'active') return
      await store.put('rooms', { ...room, state: 'ended', ended_at: now(), end_reason: 'task_lifecycle' })
    })
  }

  /** 恢复随任务结束的会话（只碰 end_reason = task_lifecycle 的）。 */
  async #reviveRoom(roomId: string): Promise<void> {
    const { store } = this.#deps
    await serializeRoomWrite(store, roomId, async () => {
      const room = store.get('rooms', roomId)
      if (room === undefined || room.state !== 'ended' || room.end_reason !== 'task_lifecycle') return
      const { ended_at: _ended, end_reason: _reason, ...rest } = room
      const revived: Room = { ...rest, state: 'active' }
      await store.put('rooms', revived)
    })
  }
}

const ACTION_TEXT: Readonly<Record<TaskAction, string>> = { close: '关闭', archive: '归档', reopen: '重新打开', restore: '恢复' }
