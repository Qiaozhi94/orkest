/**
 * T042 — 四个 Core 服务的 Typert Remote 门面（T041 配方）。只做委派，不含业务逻辑：
 * 业务在 logic.ts 的普通类里（node 测试直接覆盖）；这里带 TC39 装饰器，只进构建产物。
 *
 * F033 T032（FR-010）：每个方法都经同一个门控层（gate.ts）——Core 就绪前统一返回 `not_ready`、启动失败返回
 * `start_failed`、拿不到实例锁返回 `instance_locked`；stream 端点打开时抛出带同一拒绝码的错误。
 */
import type { CodexLoginReply, CodexLoginRequest, ModelEffortsRefresh } from '@qiaozhi/orkest-contracts'
import type { Context } from '@deepseek-ai/cordis'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'

import { coordinatorCallView } from './projection.ts'
import type { ActionInboxEntry } from './action-inbox.ts'
import type {
  AnswerApprovalInput, AnswerInputInput, InputAnswerResult, ApprovalBatchInput, ApprovalBatchPreview, ApprovalBatchResult, ApprovalBatchScope, ApprovalCardInfo, ApprovalCardInfoInput, ApprovalSettlement, ApprovalSettlementInput,
} from './types.ts'
import type { CoreGate } from './gate.ts'
import { startRoomWithTitle, startTaskWithTitle } from './auto-title-entry.ts'
import { abortable } from './abortable.ts'
import type { CoreFacts } from './types.ts'
import { reject } from './rejection.ts'
import type {
  ApprovalAnswer, ApprovalTier, AskInput, ComboOption, ComboTier, ComboTierValue, ConfirmModifiedInput, ContextPreview, CoordinatorCallView, Dispatch, ExecutionAnswer, ExecutionRef,
  ExecutionStreamItem, ExecutorStatus, Rejection, Room, PreviewInput, RoomParticipant, RoomView, SendInput, SendResult, StartOptions, StartTaskInput, StartTaskResult, Task, TaskListRow,
  LifecycleScope, RoomListRow, StartRoomInput, WindDownAction, WindDownPreview,
} from './types.ts'
import type { RuntimeView } from '@qiaozhi/orkest-core-domain'

export { OrkestPolicyRemote } from './remote-policy.ts'
export { OrkestProjectsRemote } from './remote-projects.ts'
export { OrkestCapabilitiesRemote } from './remote-capabilities.ts'

export class OrkestTasksRemote extends TypertRemoteService {
  private readonly gate: CoreGate
  constructor(ctx: Context, config: { gate: CoreGate }) { super(ctx, 'orkestTasks'); this.gate = config.gate }

  @Remote('createTask')
  async createTask(input: { goal: string; idempotencyKey: string; approvalTier?: ApprovalTier; projectId?: string }): Promise<{ task: Task; room: Room } | Rejection> { return this.gate.call(core => core.tasks.createChecked(input)) }

  @Remote('setFlags')
  async setFlags(input: { taskId: string; pinned?: boolean; starred?: boolean }): Promise<Task | Rejection> {
    const { taskId, ...flags } = input
    return this.gate.call(core => core.tasks.setFlags(taskId, flags))
  }

  /** F012 FR-004：改任务的项目（不传 = 去掉项目）；派过工后拒绝。 */
  @Remote('setTaskProject')
  async setTaskProject(input: { taskId: string; projectId?: string }): Promise<Task | Rejection> { return this.gate.call(core => core.tasks.setProject(input, core.dispatch.lifecycleHost.inQueue)) }

  /** F033 FR-009：行菜单「重命名」（空串 = 清除）。 */
  @Remote('setTitle')
  async setTitle(input: { taskId: string; title: string }): Promise<Task | Rejection> { return this.gate.call(core => core.tasks.setTitle(input.taskId, input.title)) }

  @Remote('listTasks')
  async listTasks(_input: Record<string, never>): Promise<readonly Task[] | Rejection> { return this.gate.call(core => core.tasks.listTasks()) }

  @Remote('getTask')
  async getTask(input: { taskId: string }): Promise<Task | null | Rejection> { return this.gate.call(core => core.tasks.getTask(input.taskId) ?? null) }

  // ---- F011（design §4）：改目标与任务生命周期（关闭 / 归档带先停再关预览给出的指纹）。
  @Remote('setGoal')
  async setGoal(input: { taskId: string; goal: string; expectedRevision: number }): Promise<Task | Rejection> { return this.gate.call(core => core.tasks.setGoal(input.taskId, input.goal, input.expectedRevision)) }

  @Remote('closeTask')
  async closeTask(input: { taskId: string; fingerprint: string; idempotencyKey: string }): Promise<Task | Rejection> { return this.gate.call(core => core.lifecycle.closeTask(input)) }

  @Remote('archiveTask')
  async archiveTask(input: { taskId: string; fingerprint: string; idempotencyKey: string }): Promise<Task | Rejection> { return this.gate.call(core => core.lifecycle.archiveTask(input)) }

  @Remote('reopenTask')
  async reopenTask(input: { taskId: string; idempotencyKey: string }): Promise<Task | Rejection> { return this.gate.call(core => core.lifecycle.reopenTask(input)) }

  @Remote('restoreTask')
  async restoreTask(input: { taskId: string; idempotencyKey: string }): Promise<Task | Rejection> { return this.gate.call(core => core.lifecycle.restoreTask(input)) }
}

export class OrkestRoomsRemote extends TypertRemoteService {
  private readonly gate: CoreGate
  constructor(ctx: Context, config: { gate: CoreGate }) { super(ctx, 'orkestRooms'); this.gate = config.gate }

  @Remote('getRoom')
  async getRoom(input: { roomId: string }): Promise<Room | null | Rejection> { return this.gate.call(core => core.rooms.getRoom(input.roomId) ?? null) }

  @Remote('listParticipants')
  async listParticipants(input: { roomId: string }): Promise<readonly RoomParticipant[] | Rejection> { return this.gate.call(core => core.rooms.listParticipants(input.roomId)) }

  @Remote('startRoom')
  async startRoom(input: StartRoomInput): Promise<{ room: Room; send: SendResult } | Rejection> { return this.gate.call(core => startRoomWithTitle(core, input)) }

  @Remote('renameRoom')
  async renameRoom(input: { roomId: string; title: string }): Promise<Room | Rejection> { return this.gate.call(core => core.lifecycle.renameRoom(input)) }

  @Remote('setRoomLead')
  async setRoomLead(input: { roomId: string; participantId: string }): Promise<Room | Rejection> { return this.gate.call(core => core.lifecycle.setRoomLead(input)) }

  @Remote('archiveRoom')
  async archiveRoom(input: { roomId: string }): Promise<Room | Rejection> { return this.gate.call(core => core.lifecycle.archiveRoom(input)) }

  @Remote('restoreRoom')
  async restoreRoom(input: { roomId: string }): Promise<Room | Rejection> { return this.gate.call(core => core.lifecycle.restoreRoom(input)) }

  /** F038（IR-001）：会话置顶 / 取消置顶。 */
  @Remote('setPinned')
  async setPinned(input: { roomId: string; pinned: boolean }): Promise<Room | Rejection> { return this.gate.call(core => core.lifecycle.setRoomPinned(input)) }

  /** F038（IR-002）：独立会话设审批档（任务里的会话 / 已结束 / 已归档拒绝）。 */
  @Remote('setApprovalTier')
  async setApprovalTier(input: { roomId: string; tier: ApprovalTier }): Promise<Room | Rejection> { return this.gate.call(core => core.lifecycle.setRoomApprovalTier(input)) }

  @Remote('previewWindDown')
  async previewWindDown(input: { scope: LifecycleScope; action: WindDownAction }): Promise<WindDownPreview | Rejection> { return this.gate.call(core => core.lifecycle.previewWindDown(input)) }

  @Remote('endRoom')
  async endRoom(input: { roomId: string; fingerprint: string; idempotencyKey: string }): Promise<Room | Rejection> { return this.gate.call(core => core.lifecycle.endRoom(input)) }

  @Remote('linkToNewTask')
  async linkToNewTask(input: { roomId: string; goal: string; approvalTier?: ApprovalTier; idempotencyKey: string }): Promise<{ task: Task; room: Room } | Rejection> {
    return this.gate.call(core => core.lifecycle.linkToNewTask(input))
  }
}

export class OrkestDispatchRemote extends TypertRemoteService {
  private readonly gate: CoreGate
  constructor(ctx: Context, config: { gate: CoreGate }) { super(ctx, 'orkestDispatch'); this.gate = config.gate }

  @Remote('send')
  async send(input: SendInput): Promise<SendResult | Rejection> { return this.gate.call(core => core.dispatch.send(input)) }

  /** F033 FR-006：新建任务「确认并开始」——预检 → 建任务 → 首派，一次完成。 */
  @Remote('startTask')
  async startTask(input: StartTaskInput): Promise<StartTaskResult> { return this.gate.call(core => startTaskWithTitle(core, input)) }

  /** F004 T032：派工弹窗的「会给它什么」与缺项预检（只读）。 */
  @Remote('previewContext')
  async previewContext(input: PreviewInput): Promise<ContextPreview | Rejection> { return this.gate.call(core => core.dispatch.previewContext(input)) }

  @Remote('cancelPendingStart')
  async cancelPendingStart(input: { dispatchId: string }): Promise<Dispatch | Rejection> { return this.gate.call(core => core.dispatch.cancelPendingStart(input.dispatchId)) }

  @Remote('stop')
  async stop(input: { dispatchId: string }): Promise<Dispatch | Rejection> { return this.gate.call(core => core.dispatch.stop(input.dispatchId)) }

  /** F018 FR-005：单次应答，目标执行显式给出，可带动作（once / remember / grant_dispatch / upgrade_task_to_auto）。 */
  @Remote('answerApproval')
  async answerApproval(input: AnswerApprovalInput): Promise<ApprovalAnswer | Rejection> { return this.gate.call(core => core.dispatch.answerApproval(input)) }

  /** F008 IR-004：对 agent 提问作答 / 跳过（一张卡装全部问题、一次提交）。 */
  @Remote('answerInput')
  async answerInput(input: AnswerInputInput): Promise<InputAnswerResult | Rejection> { return this.gate.call(core => core.dispatch.answerInput(input)) }

  /** F018 T029：单张审批卡的只读信息（来问原因、红线、调用摘要、「记住」候选、任务当前档与选项显隐）。 */
  @Remote('approvalCardInfo')
  async approvalCardInfo(input: ApprovalCardInfoInput): Promise<ApprovalCardInfo | Rejection> { return this.gate.call(core => core.dispatch.approvalCardInfo(input)) }

  @Remote('approvalSettlement')
  async approvalSettlement(input: ApprovalSettlementInput): Promise<ApprovalSettlement | Rejection> { return this.gate.call(core => core.dispatch.approvalSettlement(input)) }

  /** F018 FR-006：批量预览——服务端快照当前待答项（当前 Room 或全部任务），token 绑定这份清单。 */
  @Remote('previewApprovalBatch')
  async previewApprovalBatch(input: ApprovalBatchScope): Promise<ApprovalBatchPreview | Rejection> { return this.gate.call(core => core.dispatch.previewApprovalBatch(input)) }

  /** F018 FR-006：批量应答——只处理快照子集，逐项校验仍在待答、同一执行、同一会话，逐项回显原因。 */
  @Remote('answerApprovalsBatch')
  async answerApprovalsBatch(input: ApprovalBatchInput): Promise<ApprovalBatchResult | Rejection> { return this.gate.call(core => core.dispatch.answerApprovalsBatch(input)) }

  /** F014 FR-016：发起带摘要换会话（幂等）。 */
  @Remote('rotateMemberSession')
  async rotateMemberSession(input: { roomId: string; participantId: string; idempotencyKey: string }): Promise<{ ok: true; dispatch: Dispatch } | Rejection> { return this.gate.call(core => core.dispatch.rotateMemberSession(input)) }

  /** F014 FR-016：撤销待生效的换会话请求（幂等）。 */
  @Remote('cancelSessionRotation')
  async cancelSessionRotation(input: { roomId: string; participantId: string }): Promise<{ ok: true } | Rejection> { return this.gate.call(core => core.dispatch.cancelSessionRotation(input)) }

  @Remote('reprobe')
  async reprobe(input: { executionId: string }): Promise<ExecutionRef | Rejection> { return this.gate.call(core => core.dispatch.reprobe(input.executionId)) }

  @Remote('abandon')
  async abandon(input: { executionId: string }): Promise<Dispatch | Rejection> { return this.gate.call(core => core.dispatch.abandon(input.executionId)) }

  /** F033 FR-018：失败提示的「知道了」。 */
  @Remote('acknowledgeFailure')
  async acknowledgeFailure(input: { dispatchId: string }): Promise<Dispatch | Rejection> { return this.gate.call(core => core.dispatch.acknowledgeFailure(input.dispatchId)) }
}

export class OrkestProjectionRemote extends TypertRemoteService {
  private readonly gate: CoreGate
  constructor(ctx: Context, config: { gate: CoreGate }) { super(ctx, 'orkestProjection'); this.gate = config.gate }

  @Remote('codexLogin')
  async codexLogin(input: CodexLoginRequest): Promise<CodexLoginReply | Rejection> {
    const peer = this.ctx.invocation?.peer
    return this.gate.call(core => {
      if (peer?.principal.kind !== 'owner') return { kind: 'failed', reason: '只有宿主所有者可以管理 Codex 登录' }
      return core.codexLogin?.(input, peer.id, peer.signal) ?? { kind: 'failed', reason: 'Codex 登录服务不可用' }
    })
  }

  /** F011 IR-005：成员会话 id 清单（dsh 分类过滤用）。 */
  @Remote('memberSessionIds')
  async memberSessionIds(_input: Record<string, never>): Promise<{ readonly ids: readonly string[] } | Rejection> { return this.gate.call(core => ({ ids: core.projection.memberSessionIds() })) }

  /** F038（IR-004）：dsh 原生会话创建时间（只读；调用方只传经成员会话判定的原生会话 id）。 */
  @Remote('nativeCreatedAt')
  async nativeCreatedAt(input: { sessionIds: readonly string[] }): Promise<readonly { readonly sessionId: string; readonly createdAt?: number }[] | Rejection> {
    return this.gate.call(core => core.projection.nativeCreatedAt(Array.isArray(input.sessionIds) ? input.sessionIds : []))
  }

  /** F013 IR-002：新建页的初始档位与设置「Orkest」行（轻量、不等组合探测；只供显示）。 */
  @Remote('coreFacts')
  async coreFacts(_input: Record<string, never>): Promise<CoreFacts | Rejection> {
    return this.gate.call(core => core.coreFacts() ?? reject('not_ready', 'Core 没有装配 coreFacts'))
  }

  @Remote('taskList')
  async taskList(_input: Record<string, never>): Promise<readonly TaskListRow[] | Rejection> { return this.gate.call(core => core.projection.taskList()) }

  @Remote('roomView')
  async roomView(input: { roomId: string }): Promise<RoomView | Rejection> { return this.gate.call(core => core.roomView(input.roomId)) }

  @Remote('executionAnswer')
  async executionAnswer(input: { executionId: string }): Promise<ExecutionAnswer | Rejection> { return this.gate.call(core => core.projection.executionAnswer(input.executionId)) }

  /** `reuseLast`（BUG-20261121001）：沿用最近一次探测结论、不起新探测。 */
  @Remote('executors')
  async executors(input: { reuseLast?: boolean }): Promise<readonly ExecutorStatus[] | Rejection> { return this.gate.call(core => core.executors(input?.reuseLast === true ? { reuseLast: true } : undefined)) }

  /** `reuseLast`（BUG-20261121001）：沿用最近一次探测结论、不起新探测；缺省每次探测。 */
  @Remote('combos')
  async combos(input: { reuseLast?: boolean }): Promise<readonly ComboOption[] | Rejection> { return this.gate.call(core => core.combos(input?.reuseLast === true ? { reuseLast: true } : undefined)) }

  /** F014 IR-001：运行时视图（用最近结论，探测在后台）。 */
  @Remote('runtimeView')
  async runtimeView(_input: Record<string, never>): Promise<RuntimeView | Rejection> { return this.gate.call(core => core.runtimeView()) }

  /** F014 FR-017：重新检查（结论同步到派工弹窗；进行中合流）。F050：带 executorId 只查它。 */
  @Remote('recheckRuntime')
  async recheckRuntime(input: { executorId?: string }): Promise<RuntimeView | Rejection> {
    // F050 T020：带 executorId 只检查该执行器（agy 某个账号的登录结束 / 行内「重新检查」）；不带 = 概览全量。
    const executorId = typeof input?.executorId === 'string' && input.executorId !== '' ? input.executorId : undefined
    return this.gate.call(core => core.recheckRuntime(executorId))
  }

  /** F014 IR-001：运行时视图推送流（#25：收取消信号）。 */
  @Remote({ mode: 'stream' })
  async *watchRuntime(_input: Record<string, never>, signal?: AbortSignal): AsyncIterable<RuntimeView> {
    yield* this.gate.require().watchRuntime(signal)
  }

  /** F040 IR-001：组合菜单深度子菜单「不准？」里的「重新读取」（读取中再调用合并到同一次）。 */
  @Remote('refreshModelEfforts')
  async refreshModelEfforts(input: { executorId: string; model?: string }): Promise<ModelEffortsRefresh | Rejection> { return this.gate.call(core => core.refreshModelEfforts(input.executorId, input.model)) }

  /** F033 FR-006：新建任务弹窗的执行模型列表（三态 + 执行器级原因；有 10 分钟内的已验证结论就立即返回）。 */
  @Remote('startOptions')
  async startOptions(_input: Record<string, never>): Promise<StartOptions | Rejection> { return this.gate.call(core => core.startOptions()) }

  // BUG-20261007001：三条推送流都收 typert 的取消信号（最后一个参数，名字必须是 signal）。不收的话网关在断开 / 取消订阅 /
  // 宿主关停时 abort 不到它们，流挂在「等下一次变化」上永不结束——网关的 mux 关停要等每条流结束，SIGTERM 撑满 5 秒强退。
  @Remote({ mode: 'stream' })
  async *watchTaskList(_input: Record<string, never>, signal?: AbortSignal): AsyncIterable<readonly TaskListRow[]> {
    const core = this.gate.require()
    for await (const _ of abortable(core.changes(), signal)) yield core.projection.taskList()
  }

  @Remote({ mode: 'stream' })
  async *watchRoom(input: { roomId: string }, signal?: AbortSignal): AsyncIterable<RoomView> {
    // 打开 Room 时按需探测一次它的执行（CODE-010；design §5）。
    const core = this.gate.require()
    void core.dispatch.probeRoom(input.roomId).catch(() => undefined)
    for await (const _ of abortable(core.changes(), signal)) yield await core.roomView(input.roomId)
  }

  /** F011（IR-003）：会话列表推送流；收 typert 取消信号（#25）。 */
  @Remote({ mode: 'stream' })
  async *watchRoomList(_input: Record<string, never>, signal?: AbortSignal): AsyncIterable<readonly RoomListRow[]> {
    const core = this.gate.require()
    for await (const _ of abortable(core.changes(), signal)) yield core.projection.roomList()
  }

  /** F044 IR-001：收件箱（强提醒 + 按 `dispatchId` 归入的待答审批 / 提问；与 orkestAttention.current()、previewApprovalBatch({all:true}) 同源）。 */
  @Remote('actionInbox')
  async actionInbox(_input: Record<string, never>): Promise<readonly ActionInboxEntry[] | Rejection> { return this.gate.call(core => core.actionInbox()) }

  /** F044 IR-001：收件箱推送流——存储变化与两本待答账本的增删都推；门控拒绝即抛，收 typert 取消信号（#25）。 */
  @Remote({ mode: 'stream' })
  async *watchActionInbox(_input: Record<string, never>, signal?: AbortSignal): AsyncIterable<readonly ActionInboxEntry[]> {
    yield* this.gate.require().watchActionInbox(signal)
  }

  /** F011：「这次给了它什么」按版本显示目标正文。 */
  @Remote('goalText')
  async goalText(input: { taskId: string; revision: number }): Promise<{ goal: string; setAt: string } | Rejection> { return this.gate.call(core => core.projection.goalText(input.taskId, input.revision)) }

  @Remote({ mode: 'stream' })
  async *executionEvents(input: { executionId: string }, signal?: AbortSignal): AsyncIterable<ExecutionStreamItem> {
    yield* this.gate.require().executionEvents(input.executionId, signal)
  }
}

/** F005：推荐动作与协调调用（`ctx.orkestCoordinator`，design §4「Core 服务」、IR-002）。全部幂等。 */
export class OrkestCoordinatorRemote extends TypertRemoteService {
  private readonly gate: CoreGate
  constructor(ctx: Context, config: { gate: CoreGate }) { super(ctx, 'orkestCoordinator'); this.gate = config.gate }

  @Remote('listPending')
  async listPending(input: { roomId: string }): Promise<readonly Dispatch[] | Rejection> { return this.gate.call(core => core.coordinator.listPending(input.roomId)) }

  @Remote('confirm')
  async confirm(input: { dispatchId: string; idempotencyKey: string }): Promise<Dispatch | Rejection> {
    return this.gate.call(core => core.coordinator.confirm(input.dispatchId, { idempotencyKey: input.idempotencyKey }))
  }

  @Remote('confirmModified')
  async confirmModified(input: { dispatchId: string } & ConfirmModifiedInput): Promise<Dispatch | Rejection> {
    const { dispatchId, ...rest } = input
    return this.gate.call(core => core.coordinator.confirmModified(dispatchId, rest))
  }

  @Remote('reject')
  async reject(input: { dispatchId: string }): Promise<Dispatch | Rejection> { return this.gate.call(core => core.coordinator.reject(input.dispatchId)) }

  @Remote('cancelSchedule')
  async cancelSchedule(input: { dispatchId: string }): Promise<Dispatch | Rejection> { return this.gate.call(core => core.coordinator.cancelSchedule(input.dispatchId)) }

  @Remote('askCoordinator')
  async askCoordinator(input: { roomId: string } & AskInput): Promise<CoordinatorCallView | Rejection> {
    const { roomId, ...rest } = input
    return this.gate.call(async core => {
      const out = await core.coordinator.askCoordinator(roomId, rest)
      if ('ok' in out) return out
      return coordinatorCallView(out)
    })
  }

  @Remote('setRoomCarrier')
  async setRoomCarrier(input: { roomId: string; comboRef: string | null }): Promise<Room | Rejection> {
    return this.gate.call(core => core.coordinator.setRoomCarrier(input.roomId, input.comboRef))
  }

  @Remote('carriers')
  async carriers(_input: Record<string, never>): Promise<readonly string[] | Rejection> { return this.gate.call(core => core.coordinator.carriers()) }

  @Remote('tiers')
  async tiers(_input: Record<string, never>): Promise<readonly ComboTier[] | Rejection> { return this.gate.call(core => core.coordinator.tiers()) }

  @Remote('overrideTier')
  async overrideTier(input: { comboRef: string; tier: ComboTierValue }): Promise<ComboTier | Rejection> {
    return this.gate.call(core => core.coordinator.overrideTier(input.comboRef, input.tier))
  }
}
