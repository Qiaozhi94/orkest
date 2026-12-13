/**
 * F011 — 生命周期动作的组装（design §2「写 owner」、§4 接口表）：一个驱动器（lifecycle-ops.ts）、一份先停再关（wind-down.ts），
 * 任务动作（task-lifecycle.ts）与会话动作（room-lifecycle.ts）各自登记处理器。Remote 门面（remote.ts）经这里调用；
 * 续做（`resume`）由插件入口在 Core 门开之后队列外异步调用。
 */
import type { ExecutorService } from '@qiaozhi/orkest-contracts'
import type { ApprovalTier, Dispatch, Room, Task, WorkMode } from '@qiaozhi/orkest-core-domain'
import type { CoreStore, OperationLog } from '@qiaozhi/orkest-core-storage'

import { judgeAdoptionInScope } from './adoption.ts'
import type { Rejection, SendInput, SendResult } from './dispatch-types.ts'
import { defaultModeFor } from './send.ts'
import { LifecycleOps } from './lifecycle-ops.ts'
import { reject } from './rejection.ts'
import { RoomLifecycle } from './room-lifecycle.ts'
import type { StartRoomInput } from './room-lifecycle.ts'
import type { LifecycleScope } from './scope-gate.ts'
import { TaskLifecycle } from './task-lifecycle.ts'
import { tierGate } from './tier-gate.ts'
import type { TierGateDeps } from './tier-gate.ts'
import { WindDown } from './wind-down.ts'
import type { WindDownPreview } from './wind-down.ts'

export interface LifecycleServiceDeps {
  readonly store: CoreStore
  readonly operations: OperationLog
  readonly now: () => string
  readonly dispatch: {
    readonly lifecycleHost: { inQueue<T>(task: () => Promise<T>): Promise<T>; pendingApprovals(executionId: string): number }
    cancelPendingStart(dispatchId: string): Promise<Dispatch | Rejection>
    stop(dispatchId: string): Promise<Dispatch | Rejection>
    send(input: SendInput): Promise<SendResult>
    precheckSend(input: SendInput & { readonly mode: WorkMode; readonly draftRoom?: Room }): Promise<Rejection | undefined>
    readonly availability?: TierGateDeps['availability'] // F052：严格档入口闸读可用性缓存里的描述（新会话也是发送路径）
  }
  readonly coordinator: {
    reject(dispatchId: string): Promise<Dispatch | Rejection>
    cancelSchedule(dispatchId: string): Promise<Dispatch | Rejection>
  }
  readonly executors: Pick<ExecutorService, 'capability'> & Partial<Pick<ExecutorService, 'list'>>
  /** 先停再关的等待上限（毫秒，缺省 30 秒）与轮询间隔（测试用）。 */
  readonly timeoutMs?: number
  readonly pollMs?: number
  readonly log?: (line: string) => void
  /** F013：任务编号前缀（转成任务在编号链内现读；缺省 `ATL`）。 */
  readonly keyPrefix?: () => string
  /** F013（#49）：新建默认审批档（现读；只给新建独立会话用）。 */
  readonly defaultTier?: () => ApprovalTier
}

export type WindDownAction = 'end_room' | 'close' | 'archive'

export class LifecycleService {
  readonly ops: LifecycleOps
  readonly #deps: LifecycleServiceDeps
  readonly #tasks: TaskLifecycle
  readonly #rooms: RoomLifecycle

  constructor(deps: LifecycleServiceDeps) {
    this.#deps = deps
    const { store, operations, now } = deps
    const host = deps.dispatch.lifecycleHost
    this.ops = new LifecycleOps({ store, operations, now, inQueue: task => host.inQueue(task), ...(deps.log === undefined ? {} : { log: deps.log }) })
    const wind = new WindDown({
      store, operations, dispatch: deps.dispatch, coordinator: deps.coordinator, executors: deps.executors, inQueue: task => host.inQueue(task),
      pendingApprovals: id => host.pendingApprovals(id), ...(deps.timeoutMs === undefined ? {} : { timeoutMs: deps.timeoutMs }), ...(deps.pollMs === undefined ? {} : { pollMs: deps.pollMs }),
    })
    this.#tasks = new TaskLifecycle({
      store, now, ops: this.ops, wind, rejectionOf: outcome => this.rejectionOf(outcome),
      adoptOnClose: async (taskId, closedAt) => {
        const room = store.list('rooms').find(r => r.task_id === taskId)
        if (room !== undefined) await judgeAdoptionInScope({ store, operations }, { room_id: room.room_id }, closedAt)
      },
    })
    this.#rooms = new RoomLifecycle({
      store, now, ops: this.ops, wind, rejectionOf: outcome => this.rejectionOf(outcome), inQueue: task => host.inQueue(task),
      send: input => deps.dispatch.send(input), precheck: input => deps.dispatch.precheckSend(input), defaultMode: room => defaultModeFor({ store } as never, room),
      tierGate: (tier, refs) => tierGate({ store, executors: deps.executors, ...(deps.dispatch.availability === undefined ? {} : { availability: deps.dispatch.availability }) }, { tier }, refs), // F052 FR-011：与派工入口同一个闸
      ...(deps.keyPrefix === undefined ? {} : { keyPrefix: deps.keyPrefix }),
      ...(deps.defaultTier === undefined ? {} : { defaultTier: deps.defaultTier }),
    })
  }

  /** 先停再关的预览（design §4 `previewWindDown`）。 */
  previewWindDown(input: { readonly scope: LifecycleScope; readonly action: WindDownAction }): Promise<WindDownPreview | Rejection> {
    if (input.scope.taskId !== undefined && (input.action === 'close' || input.action === 'archive')) return this.#tasks.preview(input.scope.taskId, input.action)
    if (input.scope.roomId !== undefined && input.action === 'end_room') return this.#rooms.preview(input.scope.roomId)
    return Promise.resolve(reject('invalid_input', `作用域与动作不匹配：${input.action}`))
  }

  closeTask(input: { readonly taskId: string; readonly fingerprint: string; readonly idempotencyKey: string }): Promise<Task | Rejection> { return this.#tasks.closeTask(input) }
  archiveTask(input: { readonly taskId: string; readonly fingerprint: string; readonly idempotencyKey: string }): Promise<Task | Rejection> { return this.#tasks.archiveTask(input) }
  reopenTask(input: { readonly taskId: string; readonly idempotencyKey: string }): Promise<Task | Rejection> { return this.#tasks.reopenTask(input) }
  restoreTask(input: { readonly taskId: string; readonly idempotencyKey: string }): Promise<Task | Rejection> { return this.#tasks.restoreTask(input) }
  startRoom(input: StartRoomInput): Promise<{ readonly room: Room; readonly send: SendResult } | Rejection> { return this.#rooms.startRoom(input) }
  renameRoom(input: { readonly roomId: string; readonly title: string }): Promise<Room | Rejection> { return this.#rooms.renameRoom(input) }
  setRoomLead(input: { readonly roomId: string; readonly participantId: string }): Promise<Room | Rejection> { return this.#rooms.setRoomLead(input) }
  archiveRoom(input: { readonly roomId: string }): Promise<Room | Rejection> { return this.#rooms.archiveRoom(input) }
  restoreRoom(input: { readonly roomId: string }): Promise<Room | Rejection> { return this.#rooms.restoreRoom(input) }
  /** F038（IR-001）：会话置顶 / 取消置顶。 */
  setRoomPinned(input: { readonly roomId: string; readonly pinned: boolean }): Promise<Room | Rejection> { return this.#rooms.setPinned(input) }
  /** F038（IR-002）：独立会话设审批档（任务里的会话 / 已结束 / 已归档拒绝）。 */
  setRoomApprovalTier(input: { readonly roomId: string; readonly tier: ApprovalTier }): Promise<Room | Rejection> { return this.#rooms.setApprovalTier(input) }
  linkToNewTask(input: { readonly roomId: string; readonly goal: string; readonly approvalTier?: ApprovalTier; readonly idempotencyKey: string }): Promise<{ readonly task: Task; readonly room: Room } | Rejection> {
    return this.#rooms.linkToNewTask(input)
  }
  endRoom(input: { readonly roomId: string; readonly fingerprint: string; readonly idempotencyKey: string }): Promise<Room | Rejection> { return this.#rooms.endRoom(input) }

  /** 门开之后续做 pending 的生命周期操作（design §5「启动续做」）。 */
  resume(): Promise<void> {
    return this.ops.resume()
  }

  /** 失败操作的 `outcome` → 结构化拒绝：`stop_failed:<dispatchId>:<原因>` 写明哪个成员停不下来；其余按码原样返回。 */
  rejectionOf(outcome: string | undefined): Rejection {
    const text = outcome ?? ''
    if (text.startsWith('stop_failed:')) {
      const [, dispatchId = '', ...rest] = text.split(':')
      const reason = rest.join(':')
      const d = this.#deps.store.get('dispatches', dispatchId)
      const label = d?.combo_snapshot.combo_label ?? d?.combo_snapshot.combo_ref ?? '成员'
      return { ...reject('stop_failed', `${label} 停不下来：${reason}`), dispatchId, reason }
    }
    const [code = '', ...rest] = text.split(':')
    return reject(KNOWN.has(code) ? code as Rejection['code'] : 'invalid_transition', rest.join(':') || `生命周期动作没有完成：${text}`)
  }
}

const KNOWN: ReadonlySet<string> = new Set(['room_not_independent', 'room_ended', 'in_flight', 'scope_changed', 'invalid_transition'])

