/**
 * 工作面客户端状态的类型面（F033 拆分自 `store.ts`，为守 350 行上限；`store.ts` 原样转出，调用方不变）。
 * @module @qiaozhi/orkest-core-ui/client/data/store-types
 */
import type {
  ComboOption, ContextPreview, Dispatch, ExecutionAnswer, ExecutionStreamItem, ExecutorStatus, ModelEffortsRefresh, PreviewInput, RoomView, SendInput, SendResult, StartOptions, StartTaskInput, StartTaskResult, Task, TaskListRow,
} from '@qiaozhi/orkest-core-service/types'

import type { OrRejection } from './api.ts'

export type Loadable<T> =
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly value: T }
  | { readonly status: 'error'; readonly message: string }

export interface ExecutionLive {
  readonly items: readonly ExecutionStreamItem[]
  /** 本页已应答的审批（requestId → 决定）。 */
  readonly answered: Readonly<Record<string, 'allow' | 'deny'>>
  /** F018：本页应答附带的说明（requestId → 文案：「已记住…」「拒绝（批量）」「该请求已被应答，本次选择未生效」）。 */
  readonly answerNotes?: Readonly<Record<string, string>>
  /** 本轮真的结束了（收到轮次结束事件）；连接断开不算（BUG-20261004004）。 */
  readonly ended: boolean
}

export interface Selection {
  /** F011：独立会话（不属于任务的 Room）没有 taskId。 */
  readonly taskId?: string
  readonly roomId: string
  /** 「需要介入」行进入时要定位的 Dispatch。 */
  readonly focusDispatchId?: string
  /** F033 FR-006：新建任务「确认并开始」成功后直接进会话 tab。 */
  readonly openRoom?: true
}

export interface WorkbenchState {
  readonly taskList: Loadable<readonly TaskListRow[]>
  readonly selection?: Selection
  readonly room?: Loadable<RoomView>
  /** F009：选中任务的记录（概览的目标）。 */
  readonly task?: Loadable<Task>
  readonly optimistic: readonly Dispatch[]
  readonly executors: readonly ExecutorStatus[]
  readonly combos: readonly ComboOption[]
  /** 执行器状态至少读到过一次（首次探测真实 CLI 要几秒；没读到前不能说「都不在线」）。 */
  readonly executorsLoaded: boolean
  readonly live: Readonly<Record<string, ExecutionLive>>
  readonly answers: Readonly<Record<string, Loadable<ExecutionAnswer>>>
  /** 推送断开、正在自动重连（BUG-20261004005）：期间保留上一次的内容，界面标「正在重新连接…」。 */
  readonly reconnecting: { readonly taskList: boolean; readonly room: boolean }
  /** F033 FR-013：推荐行「放进输入框」的请求（composer 据此替换草稿；nonce 区分同一推荐的再次点击）。 */
  readonly draftRequest?: { readonly dispatchId: string; readonly nonce: number } | undefined
}

export interface WorkbenchStore {
  getState(): WorkbenchState
  subscribe(listener: () => void): () => void
  start(): void
  retryTaskList(): void
  select(selection: Selection): void
  retryRoom(): void
  /**
   * 重读执行器状态与可 @ 组合。`afterProbe`（BUG-20261121001）：探测刚结束后的同步——沿用那份结论、不再起探测；
   * 缺省会探测（打开 @ 选择器、选中会话时要看到刚变化的在线状态）。
   */
  refreshExecutors(options?: { readonly afterProbe?: boolean }): Promise<void>
  createTask(goal: string): Promise<void>
  /** F009 FR-009：置顶 / 收藏；结果以随后推送的任务列表为准（不做乐观改写）。 */
  setFlags(taskId: string, flags: { readonly pinned?: boolean; readonly starred?: boolean }): Promise<OrRejection<Task>>
  /** F033 FR-009：重命名；结果同样以随后推送的任务列表为准。 */
  setTitle(taskId: string, title: string): Promise<OrRejection<Task>>
  /**
   * F033 FR-006：新建任务「确认并开始」；成功即选中该任务并进会话 tab。`openIf` 在结果到达时求值、返回 false 就不跳转
   * （F033-CODE-033：用户等不及关掉了弹窗，迟到的成功不能把他拽进新任务）。
   */
  startTask(input: StartTaskInput, options?: { readonly openIf?: () => boolean }): Promise<StartTaskResult>
  /** F033 FR-006：新建任务弹窗的执行模型列表。 */
  startOptions(): Promise<StartOptions>
  /** F040 UX-001 / UX-002：「不准？」里的重新读取；成功后刷新执行器状态与可 @ 组合。 */
  refreshModelEfforts(executorId: string, model?: string): Promise<ModelEffortsRefresh>
  /** `beforeRender` 在乐观行写入之前调用（首响打点要先登记、再渲染）。 */
  send(input: SendInput, beforeRender?: (dispatchIds: readonly string[]) => void): Promise<SendResult>
  /** F004：派工弹窗的只读预览（直通 Core，不进本地状态）。 */
  previewContext(input: PreviewInput): Promise<OrRejection<ContextPreview>>
  markAnswered(executionId: string, requestId: string, decision: 'allow' | 'deny', note?: string): void
  /** F033 FR-013：把某条待确认推荐放进输入框（替换当前草稿）。 */
  requestDraft(dispatchId: string): void
  /** F018：改档 / 改红线后服务端返回的任务——是当前打开的任务就原地替换（任务头徽标、成员卡随之更新）。 */
  taskUpdated(task: Task): void
  /** F011-CODE-007：重读当前选中的任务并写回（改目标冲突后就地取最新记录）；没有选中任务或读取失败返回 undefined。 */
  reloadTask(): Promise<Task | undefined>
  /** 回答读到上限仍未落盘后，用户手动再读一次。 */
  retryAnswer(executionId: string): void
  dispose(): void
}

export interface StoreOptions {
  readonly newId?: () => string
  /** 终态执行的回答读到 in_progress 时的重读间隔与次数上限（日志可能晚于状态落盘）。 */
  readonly answerRetryMs?: number
  readonly answerRetryLimit?: number
  /** 实时事件流断开后首次重订阅的等待（此后翻倍，上限 {@link LIVE_RETRY_MAX_MS}）。 */
  readonly liveRetryMs?: number
  /** 任务列表 / Room 推送断开后首次重订阅的等待（此后翻倍，上限 {@link STREAM_RETRY_MAX_MS}）。 */
  readonly streamRetryMs?: number
  /** 从第一次断开算起，自动重连超过这么久仍不成功才转错误态（给「重试」）；0 = 不自动重连。 */
  readonly streamGiveUpMs?: number
  /** F011-CODE-007：选中任务与推送不一致时静默重读；失败或读回仍旧时按此间隔重试，每条推送至多 {@link TASK_REFRESH_LIMIT} 次。 */
  readonly taskRefreshRetryMs?: number
}
