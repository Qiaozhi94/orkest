/** 浏览器侧 CoreApi 门面（解包 unary `{ ok, value }`，stream 直通；只对 core-service 做类型导入）。 @module @qiaozhi/orkest-core-ui/client/data/api */
import type { TaskActionView } from '@qiaozhi/orkest-contracts/client'
import type { CodexLoginReply, CodexLoginRequest } from '@qiaozhi/orkest-contracts'
import { abortableStream } from '../views/out-of-scope-model.ts'
import type {
  ActionInboxEntry, ApprovalRuleRow, ApprovalTier, ApprovalTrace, CoreFacts, ApprovalTraceScope, RedLineInput,
  AnswerApprovalInput, AnswerInputInput, InputAnswerResult, ApprovalAnswer, ApprovalBatchInput, ApprovalBatchPreview, ApprovalBatchResult, ApprovalBatchScope, ApprovalCardInfo, ApprovalCardInfoInput, ApprovalSettlement, ApprovalSettlementInput, ComboOption, ContextPreview, CoordinatorCallView, Dispatch, ExecutionAnswer, ExecutionRef, ExecutionStreamItem, ExecutorStatus,
  ModelEffortsRefresh, PluginCapabilityAvailability, PreviewInput, Rejection, Room, RoomView, RuntimeView, ComboTier, ComboTierValue, SendInput, SendResult, StartOptions, StartTaskInput, StartTaskResult, Task, TaskListRow,
  LifecycleScope, RoomListRow, StartRoomInput, WindDownAction, WindDownPreview,
  ProjectDirInspection, ProjectDirListing, ProjectFileContent, ProjectFilesInput, ProjectRepoView, ProjectView, RepoRef, RuntimeHost,
  InspectProjectDirInput, ProjectFileDiffInput, ProjectFileDiffView, ProjectGitInput, ProjectGitStatus,
} from '@qiaozhi/orkest-core-service/types'

/** Remote 命名空间的服务名（`remote.<namespace>`）；core-service 的浏览器半边负责挂载。 */
export const REMOTE_SERVICES = ['remote.orkestTasks', 'remote.orkestRooms', 'remote.orkestDispatch', 'remote.orkestProjection'] as const

type Unary = (input: never) => Promise<unknown>
type Stream = (input: never) => AsyncIterable<unknown>

/** F009 / F055：可选命名空间（各自异步就绪；缺席不阻塞主连接）。 */
export const OPTIONAL_REMOTE_SERVICES = { coordinator: 'remote.orkestCoordinator', capabilities: 'remote.orkestCapabilities', policy: 'remote.orkestPolicy', projects: 'remote.orkestProjects', runtime: 'remote.orkestRuntime' } as const

/** 挂载后的四个命名空间（只声明用到的端点）。 */
export interface RemoteNamespaces {
  readonly orkestTasks: Record<'createTask' | 'setTaskProject' | 'setFlags' | 'setTitle' | 'getTask' | 'setGoal' | 'closeTask' | 'archiveTask' | 'reopenTask' | 'restoreTask', Unary>
  readonly orkestRooms: Record<'startRoom' | 'renameRoom' | 'setRoomLead' | 'previewWindDown' | 'endRoom' | 'linkToNewTask' | 'archiveRoom' | 'restoreRoom' | 'setPinned' | 'setApprovalTier', Unary>
  readonly orkestDispatch: Record<'send' | 'startTask' | 'previewContext' | 'cancelPendingStart' | 'stop' | 'answerApproval' | 'reprobe' | 'abandon' | 'acknowledgeFailure'
    | 'approvalCardInfo' | 'approvalSettlement' | 'previewApprovalBatch' | 'answerApprovalsBatch' | 'answerInput' | 'rotateMemberSession' | 'cancelSessionRotation', Unary>
  readonly orkestProjection: Record<'taskList' | 'roomView' | 'executionAnswer' | 'executors' | 'combos' | 'runtimeView' | 'recheckRuntime' | 'startOptions' | 'coreFacts' | 'refreshModelEfforts' | 'memberSessionIds' | 'nativeCreatedAt' | 'goalText', Unary> & Record<'watchTaskList' | 'watchRoom' | 'executionEvents' | 'watchRoomList' | 'watchRuntime', Stream> & Partial<Record<'codexLogin' | 'actionInbox', Unary> & Record<'watchActionInbox', Stream>>
}

/** 网关层失败（传输 / 编解码 / 服务端异常），不是业务拒绝。 */
export class RemoteCallError extends Error {
  readonly endpoint: string
  readonly detail: unknown

  constructor(endpoint: string, detail: unknown) {
    super(`${endpoint} 调用失败：${describe(detail)}`)
    this.name = 'RemoteCallError'
    this.endpoint = endpoint
    this.detail = detail
  }
}

function describe(detail: unknown): string {
  if (typeof detail === 'object' && detail !== null && 'message' in detail) return String((detail as { message: unknown }).message)
  return String(detail)
}

/** 解包 `{ ok, value }`；不是这个形状时按原值返回（容忍未包装的实现）。 */
export function unwrap<T>(endpoint: string, result: unknown): T {
  if (typeof result === 'object' && result !== null && 'ok' in result) {
    const r = result as { ok: boolean; value?: unknown; error?: unknown }
    if (r.ok === true && 'value' in r) return r.value as T
    if (r.ok === false && 'error' in r) throw new RemoteCallError(endpoint, r.error)
  }
  return result as T
}

export type OrRejection<T> = T | Rejection

/**
 * F033 FR-010：Core 就绪前 / 启动失败 / 实例锁被占时，全部 Remote 统一返回结构化拒绝。签名不含 Rejection 的读端点
 * 收到它时转成 {@link RemoteCallError}（message 带服务端原文），走调用方既有的失败路径，不让拒绝对象冒充数据。
 */
function strict<T>(endpoint: string, value: unknown): T {
  if (isRejection(value)) throw new RemoteCallError(endpoint, value)
  return value as T
}

/** 业务拒绝的判定（`Rejection` 恒为 `{ ok: false, code, message }`）。 */
export function isRejection(value: unknown): value is Rejection {
  return typeof value === 'object' && value !== null && (value as { ok?: unknown }).ok === false && typeof (value as { code?: unknown }).code === 'string'
}

export interface CoreApi {
  createTask(goal: string, idempotencyKey: string, approvalTier?: ApprovalTier, projectId?: string): Promise<{ task: Task; room: Room }>
  /** F012 `FR-004`：改任务的项目；不给 `projectId` 即去掉项目。任务已锁定时拒绝。 */
  setTaskProject(taskId: string, projectId: string | undefined): Promise<OrRejection<Task>>
  /** F009 FR-009：置顶 / 收藏。 */
  setFlags(taskId: string, flags: { readonly pinned?: boolean; readonly starred?: boolean }): Promise<OrRejection<Task>>
  /** F033 FR-006：新建任务「确认并开始」（预检 → 建任务 → 首派一次完成）。 */
  startTask(input: StartTaskInput): Promise<StartTaskResult>
  /** F033 FR-006：新建任务弹窗的执行模型列表（三态，有 10 分钟内的已验证结论就立即返回）。 */
  startOptions(): Promise<StartOptions>
  /** F013 IR-002：默认审批档、编号前缀、数据位置与构建信息（轻量、不等探测；Core 未就绪时抛 RemoteCallError）。 */
  coreFacts(): Promise<CoreFacts>
  /** F040 IR-001：重新读取某执行器的模型深度（读取中再调用合并到同一次）。 */
  refreshModelEfforts(executorId: string, model?: string): Promise<ModelEffortsRefresh>
  /** F033 FR-009：行菜单重命名（空串 = 清除，回退到目标首行）。 */
  setTitle(taskId: string, title: string): Promise<OrRejection<Task>>
  /** F009 FR-001：概览的目标（任务列表行只有标题）。 */
  getTask(taskId: string): Promise<Task | null>
  taskList(): Promise<readonly TaskListRow[]>
  /** F011 IR-005：Orkest 成员会话 id 清单。 */
  memberSessionIds(): Promise<{ readonly ids: readonly string[] }>
  /** F038 IR-004：dsh 原生会话创建时间（只读；调用方只传经成员会话判定的原生会话 id）。 */
  nativeCreatedAt(sessionIds: readonly string[]): Promise<readonly { readonly sessionId: string; readonly createdAt?: number }[]>
  /** F011 IR-003：会话列表推送流（独立与任务 Room，含已归档任务的 Room）。 */
  watchRoomList(): AsyncIterable<readonly RoomListRow[]>
  /** F011 FR-008：某版目标的正文（「这次给了它什么」按版本显示）。 */
  goalText(taskId: string, revision: number): Promise<OrRejection<{ readonly goal: string; readonly setAt: string }>>
  startRoom(input: StartRoomInput): Promise<OrRejection<{ readonly room: Room; readonly send: SendResult }>> // F011 IR-001：创建 Room 并发送首条消息
  renameRoom(roomId: string, title: string): Promise<OrRejection<Room>>
  setRoomLead(roomId: string, participantId: string): Promise<OrRejection<Room>>
  /** BUG-20261012008：归档已结束的会话（移出默认列表，不删记录）/ 恢复。 */
  archiveRoom(roomId: string): Promise<OrRejection<Room>>
  restoreRoom(roomId: string): Promise<OrRejection<Room>>
  setPinned(roomId: string, pinned: boolean): Promise<OrRejection<Room>> // F038 IR-001：仅独立会话可写
  /** F038 IR-002：独立会话设审批档（任务里的会话拒绝，改任务档）。 */
  setApprovalTier(roomId: string, tier: ApprovalTier): Promise<OrRejection<Room>>
  /** F011 IR-002：先停再关的预览（在飞执行、将作废项、指纹）。 */
  previewWindDown(scope: LifecycleScope, action: WindDownAction): Promise<OrRejection<WindDownPreview>>
  endRoom(input: { readonly roomId: string; readonly fingerprint: string; readonly idempotencyKey: string }): Promise<OrRejection<Room>>
  linkToNewTask(input: { readonly roomId: string; readonly goal: string; readonly approvalTier?: ApprovalTier; readonly idempotencyKey: string }): Promise<OrRejection<{ readonly task: Task; readonly room: Room }>>
  /** F011 IR-002：任务生命周期。 */
  setGoal(taskId: string, goal: string, expectedRevision: number): Promise<OrRejection<Task>>
  closeTask(input: { readonly taskId: string; readonly fingerprint: string; readonly idempotencyKey: string }): Promise<OrRejection<Task>>
  archiveTask(input: { readonly taskId: string; readonly fingerprint: string; readonly idempotencyKey: string }): Promise<OrRejection<Task>>
  reopenTask(taskId: string, idempotencyKey: string): Promise<OrRejection<Task>>
  restoreTask(taskId: string, idempotencyKey: string): Promise<OrRejection<Task>>
  watchTaskList(): AsyncIterable<readonly TaskListRow[]>
  actionInbox(): Promise<readonly ActionInboxEntry[]>
  watchActionInbox(signal?: AbortSignal): AsyncIterable<readonly ActionInboxEntry[]>
  roomView(roomId: string): Promise<RoomView>
  watchRoom(roomId: string): AsyncIterable<RoomView>
  executionAnswer(executionId: string): Promise<ExecutionAnswer>
  executionEvents(executionId: string): AsyncIterable<ExecutionStreamItem>
  /** `reuseLast`：沿用最近一次探测结论、不起新探测（探测刚结束后的同步用，BUG-20261121001）。 */
  executors(options?: { readonly reuseLast?: boolean }): Promise<readonly ExecutorStatus[]>
  /** 同 {@link executors}；缺省每次探测。 */
  combos(options?: { readonly reuseLast?: boolean }): Promise<readonly ComboOption[]>
  /** F014 IR-001：运行时视图（一次）、推送流与重新检查。 */
  runtimeView(): Promise<RuntimeView>
  watchRuntime(): AsyncIterable<RuntimeView>
  recheckRuntime(executorId?: string): Promise<RuntimeView>
  codexLogin?(input: CodexLoginRequest): Promise<CodexLoginReply>
  /** F014 FR-016：带摘要换会话 / 撤销。 */
  rotateMemberSession(input: { readonly roomId: string; readonly participantId: string; readonly idempotencyKey: string }): Promise<{ readonly ok: true; readonly dispatch: Dispatch } | Rejection>
  cancelSessionRotation(input: { readonly roomId: string; readonly participantId: string }): Promise<{ readonly ok: true } | Rejection>
  send(input: SendInput): Promise<SendResult>
  /** F004：派工弹窗的「会给它什么」与缺项预检（只读）。 */
  previewContext(input: PreviewInput): Promise<OrRejection<ContextPreview>>
  cancelPendingStart(dispatchId: string): Promise<OrRejection<Dispatch>>
  stop(dispatchId: string): Promise<OrRejection<Dispatch>>
  /** F018 FR-005：单次应答（目标执行显式给出，可带「记住 / 总是允许 / 切到自动档」）。 */
  answerApproval(input: AnswerApprovalInput): Promise<OrRejection<ApprovalAnswer>>
  /** F008 IR-004：对 agent 提问作答 / 跳过（一张卡、一次提交）。 */
  answerInput(input: AnswerInputInput): Promise<OrRejection<InputAnswerResult>>
  /** F018 T029：单张审批卡的来问原因、红线、「记住」候选与任务当前档（只读）。 */
  approvalCardInfo(input: ApprovalCardInfoInput): Promise<OrRejection<ApprovalCardInfo>>
  /** BUG-20261007002：已结算请求的决定与依据（Core 自动应答显示成一行「放行 · 依据」）。 */
  approvalSettlement(input: ApprovalSettlementInput): Promise<OrRejection<ApprovalSettlement>>
  /** F018 FR-006：批量预览（服务端快照 + token）与按快照子集应答。 */
  previewApprovalBatch(scope: ApprovalBatchScope): Promise<OrRejection<ApprovalBatchPreview>>
  answerApprovalsBatch(input: ApprovalBatchInput): Promise<OrRejection<ApprovalBatchResult>>
  reprobe(executionId: string): Promise<OrRejection<ExecutionRef>>
  abandon(executionId: string): Promise<OrRejection<Dispatch>>
  /** F033 FR-018：失败提示的「知道了」。 */
  acknowledgeFailure(dispatchId: string): Promise<OrRejection<Dispatch>>
}

/** 由挂载后的 Remote 命名空间构造 `CoreApi`（按对象调用端点：Remote 方法依赖 `this`，不能取出来裸调）。 */
export function coreApiOf(remote: RemoteNamespaces): CoreApi {
  const call = async <T>(ns: keyof RemoteNamespaces, name: string, input: unknown): Promise<T> => {
    const target = remote[ns] as unknown as Record<string, Unary>
    return unwrap<T>(`${ns}.${name}`, await (target[name] as Unary).call(target, input as never))
  }
  const read = async <T>(ns: keyof RemoteNamespaces, name: string, input: unknown): Promise<T> => strict<T>(`${ns}.${name}`, await call<unknown>(ns, name, input))
  const stream = <T>(name: string, input: unknown): AsyncIterable<T> => ((remote.orkestProjection as unknown as Record<string, Stream>)[name] as Stream).call(remote.orkestProjection, input as never) as AsyncIterable<T>
  return {
    createTask: (goal, idempotencyKey, approvalTier, projectId) => read('orkestTasks', 'createTask', { goal, idempotencyKey, ...(approvalTier === undefined ? {} : { approvalTier }), ...(projectId === undefined ? {} : { projectId }) }),
    setTaskProject: (taskId, projectId) => call('orkestTasks', 'setTaskProject', { taskId, ...(projectId === undefined ? {} : { projectId }) }),
    setFlags: (taskId, flags) => call('orkestTasks', 'setFlags', { taskId, ...flags }),
    setTitle: (taskId, title) => call('orkestTasks', 'setTitle', { taskId, title }),
    startTask: input => call('orkestDispatch', 'startTask', input),
    startOptions: () => read('orkestProjection', 'startOptions', {}),
    coreFacts: () => read('orkestProjection', 'coreFacts', {}),
    refreshModelEfforts: (executorId, model) => read('orkestProjection', 'refreshModelEfforts', { executorId, ...(model === undefined ? {} : { model }) }),
    getTask: taskId => read('orkestTasks', 'getTask', { taskId }),
    taskList: () => read('orkestProjection', 'taskList', {}),
    memberSessionIds: () => read('orkestProjection', 'memberSessionIds', {}),
    nativeCreatedAt: sessionIds => read('orkestProjection', 'nativeCreatedAt', { sessionIds }),
    watchRoomList: () => stream('watchRoomList', {}),
    goalText: (taskId, revision) => call('orkestProjection', 'goalText', { taskId, revision }),
    startRoom: input => call('orkestRooms', 'startRoom', input),
    renameRoom: (roomId, title) => call('orkestRooms', 'renameRoom', { roomId, title }),
    setRoomLead: (roomId, participantId) => call('orkestRooms', 'setRoomLead', { roomId, participantId }),
    archiveRoom: roomId => call('orkestRooms', 'archiveRoom', { roomId }),
    restoreRoom: roomId => call('orkestRooms', 'restoreRoom', { roomId }),
    setPinned: (roomId, pinned) => call('orkestRooms', 'setPinned', { roomId, pinned }),
    setApprovalTier: (roomId, tier) => call('orkestRooms', 'setApprovalTier', { roomId, tier }),
    previewWindDown: (scope, action) => call('orkestRooms', 'previewWindDown', { scope, action }),
    endRoom: input => call('orkestRooms', 'endRoom', input),
    linkToNewTask: input => call('orkestRooms', 'linkToNewTask', input),
    setGoal: (taskId, goal, expectedRevision) => call('orkestTasks', 'setGoal', { taskId, goal, expectedRevision }),
    closeTask: input => call('orkestTasks', 'closeTask', input),
    archiveTask: input => call('orkestTasks', 'archiveTask', input),
    reopenTask: (taskId, idempotencyKey) => call('orkestTasks', 'reopenTask', { taskId, idempotencyKey }),
    restoreTask: (taskId, idempotencyKey) => call('orkestTasks', 'restoreTask', { taskId, idempotencyKey }),
    watchTaskList: () => stream('watchTaskList', {}),
    actionInbox: () => (remote.orkestProjection.actionInbox === undefined ? Promise.resolve([]) : read('orkestProjection', 'actionInbox', {})),
    watchActionInbox: signal => (remote.orkestProjection.watchActionInbox === undefined ? (async function* () {})() : abortableStream(stream('watchActionInbox', {}), signal)),
    roomView: roomId => read('orkestProjection', 'roomView', { roomId }),
    watchRoom: roomId => stream('watchRoom', { roomId }),
    executionAnswer: executionId => read('orkestProjection', 'executionAnswer', { executionId }),
    executionEvents: executionId => stream('executionEvents', { executionId }),
    executors: options => read('orkestProjection', 'executors', (options?.reuseLast === true ? { reuseLast: true } : {})),
    combos: options => read('orkestProjection', 'combos', (options?.reuseLast === true ? { reuseLast: true } : {})),
    runtimeView: () => read('orkestProjection', 'runtimeView', {}),
    watchRuntime: () => stream('watchRuntime', {}),
    recheckRuntime: executorId => read('orkestProjection', 'recheckRuntime', executorId === undefined ? {} : { executorId }),
    codexLogin: input => read('orkestProjection', 'codexLogin', input),
    rotateMemberSession: input => call('orkestDispatch', 'rotateMemberSession', input),
    cancelSessionRotation: input => call('orkestDispatch', 'cancelSessionRotation', input),
    send: input => call('orkestDispatch', 'send', input),
    previewContext: input => call('orkestDispatch', 'previewContext', input),
    cancelPendingStart: dispatchId => call('orkestDispatch', 'cancelPendingStart', { dispatchId }),
    stop: dispatchId => call('orkestDispatch', 'stop', { dispatchId }),
    answerApproval: input => call('orkestDispatch', 'answerApproval', input),
    answerInput: input => call('orkestDispatch', 'answerInput', input),
    approvalCardInfo: input => call('orkestDispatch', 'approvalCardInfo', input),
    approvalSettlement: input => call('orkestDispatch', 'approvalSettlement', input),
    previewApprovalBatch: scope => call('orkestDispatch', 'previewApprovalBatch', scope),
    answerApprovalsBatch: input => call('orkestDispatch', 'answerApprovalsBatch', input),
    reprobe: executionId => call('orkestDispatch', 'reprobe', { executionId }),
    abandon: executionId => call('orkestDispatch', 'abandon', { executionId }),
    acknowledgeFailure: dispatchId => call('orkestDispatch', 'acknowledgeFailure', { dispatchId }),
  }
}

export type AskReason = 'no_suggestion' | 'user_asked' | 'quota_replan'
export type WorkModeName = 'discuss' | 'plan' | 'implement' | 'verify' | 'rework' | 'research'

/** F009：推荐 / 排期 / 协调动作（`remote.orkestCoordinator`，F005 design §4 Core 服务）。签名与服务端同形，便于旅程直通真实服务。 */
export interface CoordinatorApi {
  confirm(dispatchId: string, input: { readonly idempotencyKey: string }): Promise<OrRejection<Dispatch>>
  confirmModified(dispatchId: string, input: { readonly comboRef?: string; readonly mode?: WorkModeName; readonly instruction?: string; readonly idempotencyKey: string }): Promise<OrRejection<Dispatch>>
  reject(dispatchId: string): Promise<OrRejection<Dispatch>>
  cancelSchedule(dispatchId: string): Promise<OrRejection<Dispatch>>
  askCoordinator(roomId: string, input: { readonly reason: AskReason; readonly about?: string; readonly idempotencyKey: string }): Promise<OrRejection<CoordinatorCallView>>
  setRoomCarrier(roomId: string, comboRef: string | null): Promise<OrRejection<Room>>
  carriers(): Promise<readonly string[]>
  /** F014 FR-013：用户覆盖能力档次（之后协调调用不再改写它）。 */
  overrideTier(comboRef: string, tier: ComboTierValue): Promise<OrRejection<ComboTier>>
}

/** F009：插件能力 availability（`remote.orkestCapabilities`，只读）。 */
export interface CapabilitiesApi {
  list(): Promise<readonly PluginCapabilityAvailability[]>
  /** F016 T009：能力登记的任务头动作。 */
  actions(): Promise<readonly TaskActionView[]>
}

export function coordinatorApiOf(ns: Record<string, Unary>): CoordinatorApi {
  const call = async <T>(name: string, input: unknown): Promise<T> => unwrap<T>(`orkestCoordinator.${name}`, await (ns[name] as Unary).call(ns, input as never))
  return {
    confirm: (dispatchId, input) => call('confirm', { dispatchId, ...input }),
    confirmModified: (dispatchId, input) => call('confirmModified', { dispatchId, ...input }),
    reject: dispatchId => call('reject', { dispatchId }),
    cancelSchedule: dispatchId => call('cancelSchedule', { dispatchId }),
    askCoordinator: (roomId, input) => call('askCoordinator', { roomId, ...input }),
    setRoomCarrier: (roomId, comboRef) => call('setRoomCarrier', { roomId, comboRef }),
    carriers: async () => strict('orkestCoordinator.carriers', await call<unknown>('carriers', {})),
    overrideTier: (comboRef, tier) => call('overrideTier', { comboRef, tier }),
  }
}

/** F018：任务审批档、红线、本项目规则与审批记录（`remote.orkestPolicy`，F018 design §4「Core Service API」）。 */
export interface PolicyApi {
  setTaskApprovalTier(taskId: string, tier: ApprovalTier): Promise<OrRejection<Task>>
  /** 整体替换；空数组 = 删光，之后不补默认。 */
  setTaskRedLines(taskId: string, redLines: readonly RedLineInput[]): Promise<OrRejection<Task>>
  /** F012：任务内的面板传 `taskId`，列该任务工作目录的规则。 */
  listApprovalRules(taskId?: string): Promise<OrRejection<readonly ApprovalRuleRow[]>>
  revokeApprovalRule(ruleId: string): Promise<OrRejection<ApprovalRuleRow>>
  approvalTrace(scope: ApprovalTraceScope): Promise<OrRejection<ApprovalTrace>>
}

export function policyApiOf(ns: Record<string, Unary>): PolicyApi {
  const call = async <T>(name: string, input: unknown): Promise<T> => unwrap<T>(`orkestPolicy.${name}`, await (ns[name] as Unary).call(ns, input as never))
  return {
    setTaskApprovalTier: (taskId, tier) => call('setTaskApprovalTier', { taskId, tier }),
    setTaskRedLines: (taskId, redLines) => call('setTaskRedLines', { taskId, redLines }),
    listApprovalRules: taskId => call('listApprovalRules', taskId === undefined ? {} : { taskId }),
    revokeApprovalRule: ruleId => call('revokeApprovalRule', { ruleId }),
    approvalTrace: scope => call('approvalTrace', scope),
  }
}

/** F012：项目与代码仓（`remote.orkestProjects`）。业务拒绝原样返回，由界面写明原因。 */
export interface ProjectsApi {
  list(input: { readonly includeArchived?: boolean }): Promise<OrRejection<readonly ProjectView[]>>
  createProject(input: { readonly title?: string; readonly description?: string; readonly icon?: string; readonly path: string; readonly idempotencyKey: string }): Promise<OrRejection<ProjectView>>
  /** BUG-20261109002：新建项目选中目录即检查（只读）；F042 IR-002：带入口（新建 / 添加参考仓 / 改主目录）与项目。 */
  inspectDir(input: InspectProjectDirInput): Promise<OrRejection<ProjectDirInspection>>
  /** BUG-20261201001：运行时所在的机器（目录选择写明是哪台机器上的目录；WSL 下的 Windows 盘挂载点）。 */
  runtimeHost(): Promise<OrRejection<RuntimeHost>>
  /** F042 IR-004：`icon` 为字符串设置、`null` 清除、缺省不变。 */
  updateProject(input: { readonly projectId: string; readonly title?: string; readonly description?: string; readonly icon?: string | null }): Promise<OrRejection<ProjectView>>
  setArchived(input: { readonly projectId: string; readonly archived: boolean }): Promise<OrRejection<ProjectView>>
  deleteProject(input: { readonly projectId: string }): Promise<OrRejection<ProjectView>>
  addRepo(input: { readonly projectId: string; readonly path: string }): Promise<OrRejection<RepoRef>>
  removeRepo(input: { readonly projectId: string; readonly repoId: string }): Promise<OrRejection<RepoRef>>
  setPrimaryRepo(input: { readonly projectId: string; readonly path: string }): Promise<OrRejection<RepoRef>>
  listRepos(input: { readonly projectId?: string }): Promise<OrRejection<readonly ProjectRepoView[]>>
  listDir(input: ProjectFilesInput): Promise<OrRejection<ProjectDirListing>>
  readFile(input: ProjectFilesInput): Promise<OrRejection<ProjectFileContent>>
  /** F042 IR-003：只读 git 信息（分支、项目根以内的改动）。 */
  gitStatus(input: ProjectGitInput, signal?: AbortSignal): Promise<OrRejection<ProjectGitStatus>>
  /** F042 IR-003：一个文件相对 `HEAD` 的行级差异。 */
  fileDiff(input: ProjectFileDiffInput, signal?: AbortSignal): Promise<OrRejection<ProjectFileDiffView>>
}
export function projectsApiOf(ns: Record<string, Unary>): ProjectsApi {
  const call = async <T>(name: string, input: unknown, signal?: AbortSignal): Promise<T> => {
    const fn = ns[name] as unknown as (i: unknown, s?: AbortSignal) => Promise<unknown>
    return unwrap<T>(`orkestProjects.${name}`, await (signal === undefined ? fn.call(ns, input) : fn.call(ns, input, signal)))
  }
  return {
    list: input => call('listProjects', input),
    createProject: input => call('createProject', input),
    inspectDir: input => call('inspectProjectDir', input),
    runtimeHost: () => call('runtimeHost', {}),
    updateProject: input => call('updateProject', input),
    setArchived: input => call('setProjectArchived', input),
    deleteProject: input => call('deleteProject', input),
    addRepo: input => call('addRepo', input),
    removeRepo: input => call('removeRepo', input),
    setPrimaryRepo: input => call('setPrimaryRepo', input),
    listRepos: input => call('listRepos', input),
    listDir: input => call('listProjectDir', input),
    readFile: input => call('readProjectFile', input),
    gitStatus: (input, signal) => call('projectGitStatus', input, signal),
    fileDiff: (input, signal) => call('projectFileDiff', input, signal),
  }
}
export function capabilitiesApiOf(ns: Record<string, Unary>): CapabilitiesApi {
  return {
    list: async () => unwrap('orkestCapabilities.list', await (ns.list as Unary).call(ns, {} as never)),
    // 旧服务端没有 actions：当作没有动作。
    actions: async () => (ns.actions === undefined ? [] : unwrap('orkestCapabilities.actions', await (ns.actions as Unary).call(ns, {} as never))),
  }
}
