/**
 * F002 统一事件流契约（spec FR-004 / design §4）。
 *
 * 从 `spikes/shared/executor-events.ts` 的**冻结形状重写**而来（不复制 spike 文件）：
 * 除 R-001 回灌的两处新增外，字段与掩码保持不变——
 *  1. 新增第十种 kind `input_request`（agent 向用户提问，非审批）：ACP 的
 *     `elicitation/create` 与 zcode 的 `userInput.requested` 都属此类，落 `raw`
 *     会让用户看不到问题、该轮挂到超时；
 *  2. 每个事件带 `elapsedMs`（design §4「每个事件带 at 与 elapsedMs」），
 *     口径是该次执行被受理之后的毫秒数。
 *
 * F018（IR-001 / IR-005）再追加两处：`approval_request.subject?`（归一化调用摘要）与第十一种 kind
 * `tool_input`（工具入参补充，只追加）。
 *
 * 约定：
 * - 每个事件可独立序列化（JSON.stringify 后可直接写结构化日志）。
 * - `at` 是事件被适配器观察到的时刻（epoch ms）。
 * - 映射不丢失信息：无法归类的原生事件走 `raw`，并带原生 type 便于回查。
 * - 事件不是 canonical 事实：真相在 dsh session 日志，消费方按 `sessionId + seq` 去重。
 */

import type { ApprovalSubject } from './approval.ts'

/** 执行器标识（注册表动态发现，故为开放字符串）。 */
export type ExecutorId = string

/** 协议族：一个协议族一个适配器（system-design §4.1）。 */
export type ProtocolFamily =
  | 'codex_app_server'
  | 'claude_stream_json'
  | 'dsh_native'
  | 'acp'
  | 'zcode_app_server'

/** 执行器生命周期状态（`status` 事件的取值）。 */
export type ExecutorState =
  | 'starting' // 子进程已拉起，尚未握手
  | 'ready' // 握手完成，可派工
  | 'running' // 一轮执行进行中
  | 'awaiting_approval' // 阻塞等待审批应答
  | 'awaiting_input' // 阻塞等待对提问的作答（F008 IR-003；有待审批时优先报 awaiting_approval）
  | 'idle' // 一轮结束，会话仍存活
  | 'stopped' // 已按请求停止
  | 'exited' // 子进程退出

/** 令牌用量（两端都提供时填）。 */
export interface TokenUsage {
  inputTokens?: number
  outputTokens?: number
  totalTokens?: number
}

/** 一轮的上下文占用（F014 FR-016）：`used` = 本轮输入（含缓存读写）token，`window` = 该模型的上下文窗口。 */
export interface ContextUsage {
  readonly used: number
  readonly window: number
}

/** 会话引用：进程重启后恢复所需的稳定标识。 */
export interface SessionRef {
  executorId: ExecutorId
  /** 会话标识：codex 为 thread id，claude 为 session id。 */
  sessionId: string
}

/** 审批请求种类：两端各自的审批语义归一后的最小集合。 */
export type ApprovalKind =
  | 'command_execution' // 执行 shell 命令
  | 'file_write' // 写文件 / 补丁
  | 'network' // 网络访问
  | 'other'

/** agent 提问时给用户的候选（`input_request.options`）。 */
export interface InputOption {
  id: string
  label: string
  description?: string
}

/**
 * 可应答提问里的一道题（F008 IR-003）：`id` 取问题原文（执行器按原文匹配答案）；单选题可另填「其它」自由文本，
 * 多选题的答案是所选 `id` 数组。
 */
export interface InputQuestion {
  id: string
  header?: string
  question: string
  multiSelect: boolean
  options: InputOption[]
}

/**
 * 执行器给出的一个审批选项（F007 IR-003）。
 *
 * `kind` 原样取执行器的选项种类（ACP：`allow_once` / `allow_always` / `reject_once` / `reject_always`）；
 * `unavailable` 非空 = 该选项置灰、不可点，内容是给用户看的原因（持久授权类选项，裁决 #1）。
 */
export interface ApprovalOption {
  id: string
  kind: string
  label: string
  unavailable?: string
}

/** 工具结果的终态（F007 IR-003）：缺省表示执行器没有给出。 */
export type ToolResultStatus = 'completed' | 'failed' | 'cancelled'

/** {@link ToolResultStatus} 的全集（顺序固定）。 */
export const TOOL_RESULT_STATUSES = ['completed', 'failed', 'cancelled'] as const satisfies readonly ToolResultStatus[]

/** 所有事件共有的时序字段。 */
export interface EventTiming {
  /** 适配器观察到该事件的时刻（epoch ms）。 */
  readonly at: number
  /** 距该次执行被受理的毫秒数（design §4；首响分段据此计算）。 */
  readonly elapsedMs: number
  /**
   * 会话内单调序号，由**会话广播在发布时**分配（适配器不填）。
   *
   * 消费方按 `sessionId + seq` 去重——这是 design §4 一直写着、但直到有了回放才**必须**
   * 有实现对应物的那条纪律：订阅晚了会收到回放，重连也会，没有 seq 就分不清哪些已经处理过
   * （检视 F002-CODE-014）。
   */
  readonly seq?: number
}

/** 统一消息流事件（十一种 kind；`tool_input` 为 F018 追加）。 */
export type ExecutorEvent =
  | ({ kind: 'text'; delta: string } & EventTiming)
  | ({ kind: 'thinking'; delta: string } & EventTiming)
  | ({ kind: 'tool_use'; callId: string; name: string; input: unknown } & EventTiming)
  | ({
      kind: 'tool_result'
      callId: string
      output: unknown
      /** 终态（F007 IR-003）：停止后未到终态的工具记 `cancelled`，不照抄 CLI 事后报的 `completed`。 */
      status?: ToolResultStatus
    } & EventTiming)
  | ({
      kind: 'approval_request'
      requestId: string
      approvalKind: ApprovalKind
      detail: unknown
      /** 执行器给出的选项（F007 IR-003）；缺省时消费方按「允许 / 拒绝」二选渲染。 */
      options?: readonly ApprovalOption[]
      /** 归一化调用摘要（F018 IR-001）；缺省 = 适配器没给出，消费方按「摘要缺失」处理（不猜、不按规则放行）。 */
      subject?: ApprovalSubject
    } & EventTiming)
  | ({
      kind: 'input_request'
      requestId: string
      /** 有 `questions` 时为各题原文的拼接（旧消费方仍可读）。 */
      prompt: string
      options?: readonly InputOption[]
      /** 一次请求的全部问题（F008 IR-003，optional 扩展）；有它时 `options` 不填，按题作答。 */
      questions?: readonly InputQuestion[]
      /** 发起方说明（子 agent 提问时为「子 agent：<description>」），只作呈现。 */
      origin?: string
      /**
       * 这条提问还能不能被应答（缺省 true）。
       *
       * `false` 表示**适配器已经替它结算了**（v0.1 的契约没有作答入口，codex 收到提问
       * 时会立即回空答案让 CLI 继续跑）。事件仍然转交，是为了让用户看见 agent 问了什么；
       * 但消费方不得把它渲染成「等你决定」的待办——那是点了也没用的假待办
       * （检视 F002-CODE-016）。
       */
      answerable?: boolean
    } & EventTiming)
  /**
   * F014：`cause = 'recycled'` 只出现在 `exited` 上——执行器共享层空闲回收结束进程时打上（F014 design §5「空闲回收」）。
   * Core 在任何判断之前丢弃它：不结算、不进 `handing_off` 缓冲；缺省 = 普通退出（崩溃、被杀），行为不变。
   */
  | ({ kind: 'status'; state: ExecutorState; sessionId?: string; cause?: 'recycled' } & EventTiming)
  /**
   * F014：额度失败（`code = 'rate_limited'`）时执行器报告的重置时刻（epoch ms）与限额范围；解析不出就不给，不估算。
   * `limitScope = 'account'` = 整个账户的窗口（Claude `five_hour` / `seven_day`、Codex 用量上限），缺省 = 只关乎本次组合。
   */
  | ({ kind: 'error'; code: string; message: string; resetsAt?: number; limitScope?: 'account' | 'combo' } & EventTiming)
  /** F014：`context` = 本轮上下文占用（token）与窗口，CLI 报告时才给（Claude `modelUsage`、Codex `modelContextWindow`、ACP `usage_update`）。 */
  | ({ kind: 'turn_completed'; usage?: TokenUsage; context?: ContextUsage } & EventTiming)
  | ({ kind: 'raw'; sourceType: string; payload: unknown } & EventTiming)
  /**
   * 工具入参补充（F018 IR-005）：入参晚到的执行器（OpenCode 首帧 `input = {}`、完整入参在后续更新里）首次拿到完整入参时
   * 发一条，`callId` 指向已发出的 `tool_use`。**只追加**：会话日志里已写入的工具声明不改写，读时以它补齐入参。
   * 落盘随该调用的 `tool/result`（{@link TOOL_INPUT_META_KEY}），故**须先于同一调用的 `tool_result` 发出**；晚于结果到达的不落盘。
   */
  | ({ kind: 'tool_input'; callId: string; input: unknown } & EventTiming)

/**
 * 会话日志里「关轮时工具仍未返回」补写的结果正文（F018 TR-002 / design §4「结果状态保真」第 3 条）。
 *
 * 由 `executor-shared` 的会话映射写入（错误标志为 true），读时派生（core-service）据**正文全等**识别为「未知」，
 * 不算「未成功」也不算「已执行」。放在契约包：写方是插件、读方是另一个插件，二者不得互相 value-import（静默失效 #5）。
 * **改字面量等于让历史日志里的补写结果被误判为「未成功」**——只能新增识别口径，不能改它。
 */
export const UNRETURNED_TOOL_RESULT_TEXT = '工具未返回结果：本轮在它返回之前已结束，执行结果未知。'

/**
 * 工具入参补充（`tool_input` 事件）在会话日志里的落盘位置：该调用 `tool/result` 的 `data.meta[TOOL_INPUT_META_KEY]`
 * （F018 IR-005；载体选择的理由见 `executor-shared/src/mapping.ts` 文件头）。读时派生以它补齐入参，缺省即「入参未记录」。
 */
export const TOOL_INPUT_META_KEY = 'orkest_tool_input'

/** 未打时序戳的事件（适配器在发射点用 {@link stampEvent} 补齐）。 */
export type ExecutorEventDraft =
  ExecutorEvent extends infer T
    ? T extends ExecutorEvent
      ? Omit<T, 'at' | 'elapsedMs'>
      : never
    : never

/** 所有事件的 `kind` 字面量集合（测试与穷尽性检查共用）。 */
export const EXECUTOR_EVENT_KINDS = [
  'text',
  'thinking',
  'tool_use',
  'tool_result',
  'approval_request',
  'input_request',
  'status',
  'error',
  'turn_completed',
  'raw',
  // F018 IR-005：只追加在末尾，已有顺序不动。
  'tool_input',
] as const

/** `kind` 的字面量类型。 */
export type ExecutorEventKind = (typeof EXECUTOR_EVENT_KINDS)[number]

/** 给未打戳的事件补齐 `at` / `elapsedMs`；这是唯一的发射入口。 */
export function stampEvent(draft: ExecutorEventDraft, at: number, elapsedMs: number): ExecutorEvent {
  return { ...draft, at, elapsedMs } as ExecutorEvent
}

/** 事件类型守卫：用于断言适配器输出的是统一流而不是原生协议对象。 */
export function isExecutorEvent(value: unknown): value is ExecutorEvent {
  if (typeof value !== 'object' || value === null) return false
  const candidate = value as { kind?: unknown; at?: unknown; elapsedMs?: unknown }
  if (typeof candidate.at !== 'number' || typeof candidate.elapsedMs !== 'number') return false
  return (
    typeof candidate.kind === 'string' &&
    (EXECUTOR_EVENT_KINDS as readonly string[]).includes(candidate.kind)
  )
}

/**
 * 首个可见事件的时间戳（首响基线用）。
 *
 * **口径与 F001 完全一致**：忽略握手类 `status` 与兜底 `raw`。故意不在这里排除
 * `turn_completed` / `error`——NFR-004 要求「不劣于 F001 基线口径」，改口径会让
 * 两段基线不可比（要改口径必须同时重跑 F001 基线）。
 */
export function firstVisibleEventAt(events: readonly ExecutorEvent[]): number | undefined {
  const visible = events.find(event => event.kind !== 'status' && event.kind !== 'raw')
  return visible?.at
}

/** 首个可见事件本身（遥测需要它的 `elapsedMs`）。 */
export function firstVisibleEvent(events: readonly ExecutorEvent[]): ExecutorEvent | undefined {
  return events.find(event => event.kind !== 'status' && event.kind !== 'raw')
}

/**
 * 引导被执行器拒收（F007-CODE-020）的 `raw.sourceType`。ACP 族的引导是 fire-and-forget：`steer()` 已返回之后，
 * 那次追加的 `session/prompt` 才以错误回执。它不结算轮次（不能用 `error`，否则 Core 判本轮失败），由 Core 把对应
 * 的引导标为「未送达」。`text` 是被拒的引导原文——Core 按它对回同一执行上的那条引导（SteerRequest 不带 id）。
 */
export const STEER_REJECTED_SOURCE_TYPE = 'orkest/steer-rejected'

export interface SteerRejection {
  readonly text: string
  readonly reason: string
}

export function steerRejectedEvent(rejection: SteerRejection): ExecutorEventDraft & { kind: 'raw' } {
  return { kind: 'raw', sourceType: STEER_REJECTED_SOURCE_TYPE, payload: Object.freeze({ text: rejection.text, reason: rejection.reason }) }
}

/**
 * 停止请求的两条 `raw` 事件（F035-CODE-003 / 006 / 007）：执行器层每次下达停止（`agent.cancel`）都有一个身份——**发起时**的执行 id
 * 与本次请求号。这次停止是 dsh「停止并归档」下达的（同一同步轮里既有 `workspace/session-stop` 广播、又有 `cancel`，先后不论），
 * 执行器层发 `orkest/stop-archived`；停止被执行器拒绝时发 `orkest/stop-failed`。归因在发布时点定下、随事件流按序到达 Core，
 * Core 消费积压也不会把一次请求错认成另一次广播的；失败只撤销同一身份。两者都不结算轮次。
 */
export const STOP_ARCHIVED_SOURCE_TYPE = 'orkest/stop-archived'
export const STOP_FAILED_SOURCE_TYPE = 'orkest/stop-failed'

/** 一次停止请求的身份。 */
export interface StopRequestIdentity {
  readonly executionId: string
  readonly requestId: string
}

export function stopArchivedEvent(identity: StopRequestIdentity): ExecutorEventDraft & { kind: 'raw' } {
  return { kind: 'raw', sourceType: STOP_ARCHIVED_SOURCE_TYPE, payload: Object.freeze({ executionId: identity.executionId, requestId: identity.requestId }) }
}

export function stopFailedEvent(reason: string, identity: StopRequestIdentity): ExecutorEventDraft & { kind: 'raw' } {
  return { kind: 'raw', sourceType: STOP_FAILED_SOURCE_TYPE, payload: Object.freeze({ reason, executionId: identity.executionId, requestId: identity.requestId }) }
}

function identityOf(event: ExecutorEvent, sourceType: string): StopRequestIdentity | undefined {
  if (event.kind !== 'raw' || event.sourceType !== sourceType) return undefined
  const payload = event.payload as { executionId?: unknown; requestId?: unknown } | null
  if (typeof payload?.executionId !== 'string' || typeof payload.requestId !== 'string') return undefined
  return { executionId: payload.executionId, requestId: payload.requestId }
}

/** 由归档下达的停止请求的身份；不是该事件或身份不全 → `undefined`（不猜）。 */
export function stopArchiveOf(event: ExecutorEvent): StopRequestIdentity | undefined {
  return identityOf(event, STOP_ARCHIVED_SOURCE_TYPE)
}

/** 被拒的停止请求的身份；不是该事件或身份不全 → `undefined`（不猜，不按到达时的执行归属）。 */
export function stopFailureOf(event: ExecutorEvent): StopRequestIdentity | undefined {
  return identityOf(event, STOP_FAILED_SOURCE_TYPE)
}

/** 是不是停止请求相关的事件（归档归因或被拒）——绑定层据此只做簿记、不推进轮次。 */
export function isStopRequestEvent(event: ExecutorEvent): boolean {
  return event.kind === 'raw' && (event.sourceType === STOP_ARCHIVED_SOURCE_TYPE || event.sourceType === STOP_FAILED_SOURCE_TYPE)
}

/** 从事件里读引导拒收；不是该事件或 payload 形状不对 → `undefined`（不猜）。 */
export function steerRejectionOf(event: ExecutorEvent): SteerRejection | undefined {
  if (event.kind !== 'raw' || event.sourceType !== STEER_REJECTED_SOURCE_TYPE) return undefined
  const payload = event.payload as { text?: unknown; reason?: unknown } | null
  if (typeof payload !== 'object' || payload === null || typeof payload.text !== 'string') return undefined
  return { text: payload.text, reason: typeof payload.reason === 'string' ? payload.reason : '' }
}
