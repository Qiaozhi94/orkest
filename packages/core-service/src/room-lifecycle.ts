/**
 * F011 — 会话（Room）的生命周期动作（spec `FR-003`–`FR-006`、`IR-001`；design §5「结束会话阶段」「独立会话与新会话的创建」「转成任务阶段」）。
 *
 * Room 的写 owner 是 orkestRooms（这里）；一切已有 Room 记录的读改写都在 `serializeRoomWrite` 链内现读现写、只改本动作字段
 * （room-writes.test.ts 登记）。结束会话经先停再关：`closing` → `commit_room`（ended + end_reason = user）→ `commit_events`；
 * 不涉及 Task，只闸该 Room（同任务的其它会话照常）。`end_reason = user` 的会话永不恢复（spec §5）。
 */
import { APPROVAL_TIERS, DEFAULT_APPROVAL_TIER, DEFAULT_RED_LINES, participantRoleOf, roomCreationIdsOf, taskApprovalTier, taskCreationIdsOf } from '@qiaozhi/orkest-core-domain'
import type { ApprovalTier, Room, Task, WorkMode } from '@qiaozhi/orkest-core-domain'
import type { CoreStore } from '@qiaozhi/orkest-core-storage'

import type { Rejection, SendInput, SendResult } from './dispatch-types.ts'
import { writeEvents } from './lifecycle-events.ts'
import type { LifecycleHandler, LifecycleOps } from './lifecycle-ops.ts'
import { reject } from './rejection.ts'
import { projectTargetRejection } from './tasks.ts'
import { ensureUserParticipant, putIfAbsent } from './room-writer.ts'
import { pendingLifecycleOn, scopeClosing, scopeWritable, taskWritable } from './scope-gate.ts'
import { dispatchExtrasOf, startRoomInputRejection, startRoomModeOf, titleOf } from './start-room-input.ts'
import type { StartRoomInput } from './start-room-input.ts'
import { putNewTask, serializeRoomWrite, serializeTaskWrite } from './task-writes.ts'
import type { WindDown, WindDownPreview } from './wind-down.ts'

export { ROOM_PROJECT_IN_TASK } from './start-room-input.ts'
export type { StartRoomInput } from './start-room-input.ts'

export interface RoomLifecycleDeps {
  readonly store: CoreStore
  readonly now: () => string
  readonly ops: LifecycleOps
  readonly wind: WindDown
  readonly rejectionOf: (outcome: string | undefined) => Rejection
  /** 派工串行队列的临界段（新会话：查闸、预检、建 Room 与派工入口互斥）。 */
  readonly inQueue: <T>(task: () => Promise<T>) => Promise<T>
  /** 普通发送与只判不写的预检（同一套解析、预检与在飞分流，FR-003）。 */
  readonly send: (input: SendInput) => Promise<SendResult>
  readonly precheck: (input: SendInput & { readonly mode: WorkMode; readonly draftRoom?: Room }) => Promise<Rejection | undefined>
  /** 任务内新会话继承同任务既有会话的常规行为；独立会话首派默认讨论。 */
  readonly defaultMode: (room: Room) => WorkMode
  /** F013：任务编号前缀（现读；缺省 `ATL`）。 */
  readonly keyPrefix?: () => string
  /** F013（#49）：新建默认审批档（现读）；**只**在 `startRoom` 新建独立会话、请求不带档时调用。转成任务不读它。 */
  readonly defaultTier?: () => ApprovalTier
  /** F052 FR-011：严格档入口闸（`tier-gate.ts`，按给定档判）；缺省不判（交付前段与执行器仍会拒绝）。 */ readonly tierGate?: (tier: ApprovalTier, comboRefs: readonly (string | undefined)[]) => Promise<Rejection | undefined>
}

const P = { closing: 'closing', room: 'commit_room', events: 'commit_events', task: 'create_task', link: 'link_room' } as const
const IN_FLIGHT: ReadonlySet<string> = new Set(['pending_start', 'submitted'])
type RoomWithStartMode = { readonly room: Room; readonly mode: WorkMode }

export class RoomLifecycle {
  readonly #deps: RoomLifecycleDeps

  constructor(deps: RoomLifecycleDeps) {
    this.#deps = deps
    deps.ops.register('end_room', this.#endHandler())
    deps.ops.register('link_to_task', this.#linkHandler())
  }

  /**
   * 转成任务（FR-004）：新建任务（目标必填、审批档三选一，不建主 Room）并把这个独立会话关联过去——只写 Room 的 task_id 与
   * linked_at，不复制、不回写任何消息 / 派工 / 执行（DR-007）。会话里有在飞执行时拒绝；整个操作期间该 Room 的作用域闸挂起。
   */
  async linkToNewTask(input: { readonly roomId: string; readonly goal: string; readonly approvalTier?: ApprovalTier; readonly idempotencyKey: string }): Promise<{ readonly task: Task; readonly room: Room } | Rejection> {
    const { store, ops } = this.#deps
    const goal = typeof input.goal === 'string' ? input.goal.trim() : ''
    if (goal === '') return reject('invalid_input', '目标不能为空')
    // F038（DR-004 / F038-DOC-006）：显式带档以传入为准（先校验）；未带档时**不在这里读**会话当前的档——
    // 这里在 pending 操作建立之前、队列之外，读完到建立之间用户仍能改档而被静默丢弃（F038-CODE-026）。
    // 改由 `link_to_task` 的首阶段在 pending 建立之后读（此后 `setApprovalTier` 被作用域闸拒绝，档不会再变）。
    if (input.approvalTier !== undefined && !(APPROVAL_TIERS as readonly string[]).includes(input.approvalTier)) return reject('invalid_input', `未知的审批档：${String(input.approvalTier)}`)
    const taskId = taskCreationIdsOf(`link_to_task:${input.idempotencyKey}`).task_id
    const op = await ops.start({
      action: 'link_to_task', scope: { roomId: input.roomId }, request: { roomId: input.roomId, goal, ...(input.approvalTier === undefined ? {} : { approvalTier: input.approvalTier }) }, key: input.idempotencyKey, roomId: input.roomId,
      admit: () => this.#linkable(input.roomId), targets: () => ({ task: [taskId] }),
    })
    if ('code' in op) return op
    if (op.state === 'failed') return this.#deps.rejectionOf(op.outcome)
    const task = store.get('tasks', taskId)
    const room = store.get('rooms', input.roomId)
    return task === undefined || room === undefined ? reject('room_not_found', `会话不存在：${input.roomId}`) : { task, room }
  }

  #linkable(roomId: string): Rejection | undefined {
    const { store } = this.#deps
    const room = store.get('rooms', roomId)
    if (room === undefined) return reject('room_not_found', `会话不存在：${roomId}`)
    if (room.task_id !== undefined) return reject('room_not_independent', '这个会话已经属于一个任务')
    if (room.state === 'ended') return reject('room_ended', '会话已结束：不能转成任务')
    if (store.list('dispatches').some(d => d.room_id === roomId && IN_FLIGHT.has(d.state))) return reject('in_flight', '成员还在跑：等它结束或停止后再转')
    return undefined
  }

  #linkHandler(): LifecycleHandler {
    const { store, now } = this.#deps
    return {
      first: P.task,
      run: async (phase, op, intent) => {
        const roomId = intent.scope.roomId ?? ''
        const taskId = intent.targets?.task?.[0] ?? ''
        if (phase === P.task) {
          const request = intent.request as { readonly goal: string; readonly approvalTier?: ApprovalTier }
          // pending 已建立：会话的档此后改不动（setApprovalTier 被作用域闸拒绝），读到的就是转换那一刻的档；缺字段按标准。
          const tier = request.approvalTier ?? store.get('rooms', roomId)?.approval_tier ?? DEFAULT_APPROVAL_TIER
          // F043 FR-002：会话已有草稿目录 → 新任务记录同一路径（随迁），成员续派不换会话、不换目录；没有就不写，此后按 FR-001 判定。
          const scratch = store.get('rooms', roomId)?.scratch_path
          // F053 FR-003（#58）：会话属于项目 → 新任务带同一项目（不论项目是否已归档），成员续派仍在主目录、不换会话。
          // pending 已建立、会话记录此后不变，重做本阶段读到同一个值；项目会话从不建草稿目录（DR-004），两者互斥。
          const project = store.get('rooms', roomId)?.project_id
          await serializeTaskWrite(store, taskId, async () => {
            const at = now()
            // F013（DR-001）：任务链内再进全局编号链取号（重做本阶段时记录已在，不取号）。
            await putNewTask(store, {
              task_id: taskId, goal: request.goal, lifecycle: 'open', work_state: 'idle', pinned: false, starred: false, created_at: at, updated_at: at,
              approval_tier: tier, red_lines: DEFAULT_RED_LINES.map(r => ({ ...r })),
              // DR-004 / F053-CODE-003：项目与草稿目录互斥，项目优先——会话有项目就不随迁 scratch_path（正常数据下本就没有）。
              ...(project !== undefined ? { project_id: project } : scratch === undefined ? {} : { scratch_path: scratch }),
            }, this.#deps.keyPrefix)
          })
          return { next: P.link }
        }
        if (phase === P.link) {
          const linked = await this.#linkRoom(roomId, taskId)
          return linked ? { next: P.events } : { fail: 'room_not_independent:会话已经属于另一个任务' }
        }
        await writeEvents(store, op.operation_id, now(), [{ kind: 'room_linked', room_id: roomId, task_id: taskId, actor: 'user', detail: { task_id: taskId } }])
        return { done: true }
      },
    }
  }

  /** 条件写：Room 无 task_id 才写；已是本操作的任务则跳过；已是别的任务 → false。 */
  async #linkRoom(roomId: string, taskId: string): Promise<boolean> {
    const { store, now } = this.#deps
    return serializeRoomWrite(store, roomId, async () => {
      const room = store.get('rooms', roomId)
      if (room === undefined) return false
      if (room.task_id === taskId) return true
      if (room.task_id !== undefined) return false
      await store.put('rooms', { ...room, task_id: taskId, linked_at: now() })
      return true
    })
  }

  /**
   * 新会话的首条消息（独立：无 task_id；任务内：写 task_id）。派工队列内：查闸 → 预检（零写入）→ putIfAbsent Room → 用户参与者 →
   * 幂等记录；之后照普通发送交 `send`（按 clientMessageId 幂等）。id 由幂等键派生（DR-001）：同键重放返回同一 Room。
   */
  async startRoom(input: StartRoomInput): Promise<{ readonly room: Room; readonly send: SendResult } | Rejection> {
    const { store, now } = this.#deps
    const invalid = startRoomInputRejection(input)
    if (invalid !== undefined) return invalid
    const ids = roomCreationIdsOf(input.idempotencyKey)
    const created = await this.#deps.inQueue(async (): Promise<RoomWithStartMode | Rejection> => {
      const mode = startRoomModeOf(store, input, ids.room_id, this.#deps.defaultMode)
      const existing = store.get('idempotency', ids.idempotency_key) === undefined ? undefined : store.get('rooms', ids.room_id)
      if (existing !== undefined) {
        // 原请求的所属任务：转成任务写过 linked_at 的，原请求不带任务（DR-007）。
        const original = existing.linked_at === undefined ? existing.task_id : undefined
        // F053 DR-003：原请求的项目即会话记录的 project_id（写后不变；任务会话不写它）。
        return original === input.taskId && existing.project_id === input.projectId ? { room: existing, mode } : reject('idempotency_conflict', '这个新会话请求已用于另一个作用域；请重新打开后再发')
      }
      // F053 FR-001：项目必须存在且未归档（与 startTask 同一校验），零写入拒绝。
      const projectRefused = projectTargetRejection(store, input.projectId)
      if (projectRefused !== undefined) return projectRefused
      if (input.taskId !== undefined) {
        if (store.get('tasks', input.taskId) === undefined) return reject('task_not_found', `任务不存在：${input.taskId}`)
        const closed = taskWritable(store, input.taskId)
        if (closed !== undefined) return closed
      }
      const standaloneTier = input.taskId === undefined ? input.approvalTier ?? this.#deps.defaultTier?.() ?? DEFAULT_APPROVAL_TIER : undefined // F013 DR-002 / #49：独立会话写显式档（请求不带档时读默认档，只读一次）
      const tierBlocked = await this.#deps.tierGate?.(standaloneTier ?? taskApprovalTier(store.get('tasks', input.taskId as string) as Task), input.mentions.map(m => ('comboRef' in m ? m.comboRef : undefined))) // F052 FR-011：按将要生效的档判（任务档 / 独立会话档），不支持即零写入
      if (tierBlocked !== undefined) return tierBlocked
      const first = { roomId: ids.room_id, clientMessageId: input.clientMessageId, body: input.body, mentions: input.mentions, mode, ...dispatchExtrasOf(input) }
      // 预检带上尚未落盘的 Room（所属任务即范围）：归入实例的合法性在建 Room 之前判定（F011-CODE-003）。
      const project = input.projectId === undefined ? {} : { project_id: input.projectId }
      // F053-CODE-002：预检（precheckSend）不解析工作目录、不读项目，草稿 Room 不带 project_id；项目只随落盘记录写入。
      const draftRoom: Room = { room_id: ids.room_id, ...(input.taskId === undefined ? {} : { task_id: input.taskId }), title: titleOf(input.body), state: 'active', created_at: now() }
      const refused = await this.#deps.precheck({ ...first, draftRoom })
      if (refused !== undefined) return refused
      const at = now()
      const room = await putIfAbsent(store, 'rooms', ids.room_id, {
        room_id: ids.room_id, ...(input.taskId === undefined ? {} : { task_id: input.taskId }), ...project, title: titleOf(input.body), state: 'active', created_at: at,
        ...(standaloneTier === undefined ? {} : { approval_tier: standaloneTier }),
      })
      await ensureUserParticipant({ store, now }, room.room_id)
      await putIfAbsent(store, 'idempotency', ids.idempotency_key, { idempotency_key: ids.idempotency_key, kind: 'start_room', object_id: room.room_id, created_at: at })
      return { room, mode }
    })
    if ('code' in created) return created
    const { room, mode } = created
    const send = await this.#deps.send({
      roomId: room.room_id, clientMessageId: input.clientMessageId, body: input.body, mentions: input.mentions, mode, modeSource: input.mode === undefined ? 'default' : 'user', ...dispatchExtrasOf(input),
    })
    return { room: store.get('rooms', room.room_id) ?? room, send }
  }

  /** 重命名（独立或任务内都可）：只改 title（trim 后不得为空）。 */
  renameRoom(input: { readonly roomId: string; readonly title: string }): Promise<Room | Rejection> {
    const { store } = this.#deps
    const title = typeof input.title === 'string' ? input.title.trim() : ''
    if (title === '') return Promise.resolve(reject('invalid_input', '会话名称不能为空'))
    return serializeRoomWrite(store, input.roomId, async () => {
      const room = store.get('rooms', input.roomId)
      if (room === undefined) return reject('room_not_found', `会话不存在：${input.roomId}`)
      if (room.title === title && room.title_source === 'manual') return room
      const next: Room = { ...room, title, title_source: 'manual' }
      await store.put('rooms', next)
      return next
    })
  }

  setRoomLead(input: { readonly roomId: string; readonly participantId: string }): Promise<Room | Rejection> {
    const { store } = this.#deps
    return serializeRoomWrite(store, input.roomId, async () => {
      const room = store.get('rooms', input.roomId)
      if (room === undefined) return reject('room_not_found', `会话不存在：${input.roomId}`)
      const locked = scopeWritable(store, input.roomId)
      if (locked !== undefined) return locked
      const member = store.get('participants', input.participantId)
      if (member?.room_id !== room.room_id || member.kind !== 'agent' || member.state !== 'active') return reject('invalid_input', '请选择此会话中可续聊的成员')
      if (participantRoleOf(member) !== 'default') return reject('invalid_input', '检视成员与历史编号成员不能设为会话主理人')
      if (room.lead_participant_id === member.participant_id) return room
      const next: Room = { ...room, lead_participant_id: member.participant_id }
      await store.put('rooms', next)
      return next
    })
  }

  /** BUG-20261012008：只给用户已结束的会话写 `archived_at`。随任务结束的会话跟随任务恢复。 */
  archiveRoom(input: { readonly roomId: string }): Promise<Room | Rejection> {
    const { store, now } = this.#deps
    return serializeRoomWrite(store, input.roomId, async () => {
      const room = store.get('rooms', input.roomId)
      if (room === undefined) return reject('room_not_found', `会话不存在：${input.roomId}`)
      if (room.archived_at !== undefined) return room
      if (room.state !== 'ended') return reject('invalid_transition', '只有已结束的会话能归档：先结束会话')
      if (room.end_reason === 'task_lifecycle') return reject('invalid_transition', '这个会话随任务关闭而结束：要移出列表请归档整个任务')
      const next: Room = { ...room, archived_at: now() }
      await store.put('rooms', next)
      return next
    })
  }

  /** BUG-20261012008：恢复归档的会话——只去掉 `archived_at`（仍是已结束）；未归档时原样返回。 */
  restoreRoom(input: { readonly roomId: string }): Promise<Room | Rejection> {
    const { store } = this.#deps
    return serializeRoomWrite(store, input.roomId, async () => {
      const room = store.get('rooms', input.roomId)
      if (room === undefined) return reject('room_not_found', `会话不存在：${input.roomId}`)
      if (room.archived_at === undefined) return room
      const { archived_at: _archivedAt, ...next } = room
      await store.put('rooms', next)
      return next
    })
  }

  /** F038（IR-001 / DR-002）：置顶 / 取消置顶——只写 Room 的 optional `pinned`，不改其它字段；已是目标值时原样返回。 */
  setPinned(input: { readonly roomId: string; readonly pinned: boolean }): Promise<Room | Rejection> {
    const { store } = this.#deps
    if (typeof input.roomId !== 'string' || input.roomId === '') return Promise.resolve(reject('invalid_input', 'roomId 必须是非空字符串'))
    if (typeof input.pinned !== 'boolean') return Promise.resolve(reject('invalid_input', 'pinned 必须是布尔值'))
    return serializeRoomWrite(store, input.roomId, async () => {
      const room = store.get('rooms', input.roomId)
      if (room === undefined) return reject('room_not_found', `会话不存在：${input.roomId}`)
      if ((room.pinned ?? false) === input.pinned) return room
      const next: Room = { ...room, pinned: input.pinned }
      await store.put('rooms', next)
      return next
    })
  }

  /** F038（IR-002 / DR-004）：独立会话设审批档——任务里的会话（随任务档）、已结束、已归档一律拒绝；同值幂等。 */
  setApprovalTier(input: { readonly roomId: string; readonly tier: ApprovalTier }): Promise<Room | Rejection> {
    const { store } = this.#deps
    if (!(APPROVAL_TIERS as readonly string[]).includes(input.tier)) return Promise.resolve(reject('invalid_input', `未知的审批档：${String(input.tier)}`))
    return serializeRoomWrite(store, input.roomId, async () => {
      const room = store.get('rooms', input.roomId)
      if (room === undefined) return reject('room_not_found', `会话不存在：${input.roomId}`)
      const pending = pendingLifecycleOn(store, { roomId: input.roomId })
      if (pending !== undefined) return scopeClosing(pending, '改审批档')
      if (room.task_id !== undefined) return reject('invalid_transition', '这个会话属于任务：审批档随任务，请在任务设置里改')
      if (room.state === 'ended') return reject('invalid_transition', '会话已结束：不能再改审批档')
      if (room.archived_at !== undefined) return reject('invalid_transition', '会话已归档：先恢复再改审批档')
      if (room.approval_tier === input.tier) return room
      const next: Room = { ...room, approval_tier: input.tier }
      await store.put('rooms', next)
      return next
    })
  }

  /** 结束会话的预览：已结束 → room_ended；作用域正在处理 / 任务已关闭 → 对应拒绝。 */
  async preview(roomId: string): Promise<WindDownPreview | Rejection> {
    const refused = this.#endable(roomId)
    return refused ?? this.#deps.wind.preview({ roomId })
  }

  async endRoom(input: { readonly roomId: string; readonly fingerprint: string; readonly idempotencyKey: string }): Promise<Room | Rejection> {
    const { store, wind, ops } = this.#deps
    const scope = { roomId: input.roomId }
    const op = await ops.start({
      action: 'end_room', scope, request: { roomId: input.roomId }, key: input.idempotencyKey, roomId: input.roomId,
      admit: () => this.#endable(input.roomId) ?? (wind.fingerprint(scope) === input.fingerprint ? undefined : reject('scope_changed', '在跑的成员或待确认推荐有变化：请重新确认')),
      targets: () => ({ ...wind.targetsOf(scope) }),
    })
    if ('code' in op) return op
    if (op.state === 'failed') return this.#deps.rejectionOf(op.outcome)
    return store.get('rooms', input.roomId) ?? reject('room_not_found', `会话不存在：${input.roomId}`)
  }

  #endable(roomId: string): Rejection | undefined {
    if (this.#deps.store.get('rooms', roomId) === undefined) return reject('room_not_found', `会话不存在：${roomId}`)
    return scopeWritable(this.#deps.store, roomId)
  }

  #endHandler(): LifecycleHandler {
    const { store, now } = this.#deps
    return {
      first: P.closing,
      run: async (phase, op, intent) => {
        const roomId = intent.scope.roomId ?? ''
        if (phase === P.closing) {
          const r = await this.#deps.wind.close({ scope: intent.scope, targets: { inFlight: intent.targets?.inFlight ?? [], proposals: intent.targets?.proposals ?? [], schedules: intent.targets?.schedules ?? [] } })
          return 'fail' in r ? r : { next: P.room }
        }
        if (phase === P.room) {
          await this.#commitRoom(roomId)
          return { next: P.events }
        }
        const room = store.get('rooms', roomId)
        await writeEvents(store, op.operation_id, now(), [{
          kind: 'room_ended', room_id: roomId, ...(room?.task_id === undefined ? {} : { task_id: room.task_id }), actor: 'user',
          detail: { reason: 'user', stopped: intent.targets?.inFlight ?? [], voided: [...(intent.targets?.proposals ?? []), ...(intent.targets?.schedules ?? [])] },
        }])
        return { done: true }
      },
    }
  }

  /** 结束会话的写入（Room 链内现读现写；已结束的不动）。 */
  async #commitRoom(roomId: string): Promise<void> {
    const { store, now } = this.#deps
    await serializeRoomWrite(store, roomId, async () => {
      const room = store.get('rooms', roomId)
      if (room === undefined || room.state !== 'active') return
      await store.put('rooms', { ...room, state: 'ended', ended_at: now(), end_reason: 'user' })
    })
  }
}
