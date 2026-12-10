/**
 * `executor-acp` 的类型面（F007 FR-001 / design §2）。
 *
 * 三个冻结接口（`AdapterOpenInput` / `ExecutorSession` / `ExecutorAdapter`）的 owner 是插件 `executor-shared`，
 * 它不能被 value-import（CLAUDE.md 静默失效清单第 5 条），因此这里**按字段镜像**（与 `executor-claude-code/src/types.ts`
 * 同一做法）：形状漂移时执行器插件的 `register(adapter)` 调用点会在编译期变红。
 *
 * 本文件另定义协议层唯一的扩展点 {@link AcpAgentProfile}：第二个 ACP agent 只实现它，协议层源码不出现任何 agent 名（SC-002）。
 */

import type {
  ModelEffortsRefresh,
  AdapterProbe,
  AdapterRuntimeInfo,
  ApprovalResponse,
  ApprovalTier,
  ExecutorDescriptor,
  ExecutorEvent,
  ExecutorEventDraft,
  ExecutorId,
  HostToolCall,
  HostToolSpec,
  HostToolVerdict,
  SessionRef,
} from '@qiaozhi/orkest-contracts'

import type { AcpTextHandoff } from './text-handoff.ts'

/** 起一次执行（镜像 `executor-shared` 的 `AdapterOpenInput`）。 */
export interface AdapterOpenInput {
  readonly executionId: string
  readonly workspace: string
  readonly prompt: string
  readonly model?: string
  readonly effort?: string
  readonly configId?: string
  readonly resumeSessionId?: string
  /** 续接时所有权记录里的拉起主版本（F040 FR-008；缺省 = 记录没有，F040 之前的旧记录）。 */
  readonly recordedLaunchMajor?: number
  readonly env?: Readonly<Record<string, string>>
  /** F040 T031：调用方渲染提示时选定的宿主工具通道（只用于 start；镜像 executor-shared）。 */
  readonly expectedHostToolChannel?: 'tool' | 'text_block'
  /** F018 IR-004：本次交付的审批档（镜像 executor-shared；F040-CODE-027 用它判已保存的「总是允许」）。 */
  readonly approvalTier?: ApprovalTier
  readonly hostTools?: readonly HostToolSpec[]
  readonly onHostToolCall?: (call: AdapterHostToolCall) => Promise<HostToolVerdict>
}

/** 适配器上报的一次宿主工具调用（镜像；`executionId` / `callSeq` 由共享层盖章）。 */
export type AdapterHostToolCall = Pick<HostToolCall, 'toolName' | 'args' | 'via' | 'source'>

/** 按轮覆盖的模型 / 深度与本次交付的审批档（镜像 `TurnOverrides`）。 */
export interface TurnOverrides {
  readonly model?: string
  readonly effort?: string
  readonly approvalTier?: ApprovalTier
}

/** 一个由适配器管理的执行会话（镜像 `ExecutorSession`）。 */
export interface ExecutorSession {
  readonly executorId: ExecutorId
  readonly sessionRef: SessionRef
  readonly events: AsyncIterable<ExecutorEvent>
  readonly hostToolsDeclared?: readonly string[]
  /** F040 T031：拉起计划决定的宿主工具通道（共享层 `opened()` 同步记录）。 */
  readonly hostToolChannel?: 'text_block'
  /** 本次拉起所按的 CLI 主版本（F040 FR-008：共享层记进所有权记录）。 */
  readonly launchMajor?: number
  steer(message: string): Promise<void>
  stop(): Promise<void>
  approve(response: ApprovalResponse): Promise<void>
  continue(prompt: string, overrides?: TurnOverrides): Promise<void>
  dispose(): Promise<void>
}

/** 适配器（镜像 `ExecutorAdapter`；ACP 族不提供 `openSealed`，spec Q-004 / FR-011）。 */
export interface ExecutorAdapter {
  readonly descriptor: ExecutorDescriptor
  /** 接管必须有记录的工作目录（ACP 的 resume / load 都按 cwd 定位会话；F007 FR-007）。 */
  readonly requiresRecordedWorkspace?: boolean
  probe(): Promise<AdapterProbe>
  runtimeInfo(probe: AdapterProbe): Promise<AdapterRuntimeInfo>
  open(input: AdapterOpenInput): Promise<ExecutorSession>
  /** 重新读取深度目录（F040 IR-001）；不维护深度目录的适配器不实现。 */
  refreshModelEfforts?(model?: string): Promise<ModelEffortsRefresh>
}

/** 进程句柄（runner 的 `ManagedProcess` 按结构声明；本包不 import runner，更不 import `node:child_process`）。 */
export interface AcpProcessLike {
  write(data: string): void
  endStdin(): void
  readonly lines: AsyncIterable<string>
  /** stderr 按行（runner 的 `ManagedProcess` 有；会话持续消费，只留脱敏后的尾部进诊断，F007-CODE-015）。 */
  readonly stderr?: AsyncIterable<string>
  terminate(): Promise<void>
  readonly exit: Promise<{ code: number | null }>
  readonly exited: boolean
}

/** spawn 入口（runner 的 `spawn` 的子集；由执行器插件传入）。 */
export type AcpSpawn = (spec: { readonly argv: readonly string[]; readonly cwd: string; readonly env?: Readonly<Record<string, string>> }) => AcpProcessLike

/** 会话 agent 的审批核验结论（档案给出判据，协议层只执行「不通过即不发首轮」）。 */
export type AcpApprovalVerdict = { readonly ok: true } | { readonly ok: false; readonly reason: string }

/**
 * 与拉起并行得到的核验器：输入会话所用 agent（`configOptions` 中 `category = mode` 的 `currentValue`），
 * 以及会话可选的全部 mode（F040 会话 agent 闸要求它们全部已注入审批规则）。
 */
export type AcpApprovalGate = (sessionAgent: string | undefined, context?: { readonly modes: readonly string[] }) => AcpApprovalVerdict

/**
 * 判定禁用工具与逐次审批闸时给档案看的工具调用事实（F047 T018）：一律取该 `toolCallId` 的 `tool_call` **首帧**——`title` /
 * `kind` / `locations`（ACP 原字段，路径为绝对路径）。首帧没带的字段缺省，由档案决定怎么判（如 agy 视为不确定）。
 */
export interface AcpToolCallFacts {
  readonly title?: string
  readonly kind?: string
  readonly locations?: readonly { readonly path: string; readonly line?: number }[]
}

/** {@link AcpLaunchPlan.afterOpen} 能用的连接面：只有设会话配置这一个调用（协议层加时限）。 */
export interface AcpOpenedConnection {
  setSessionConfigOption(params: { readonly sessionId: string; readonly configId: string; readonly value: string }): Promise<{ readonly configOptions?: unknown }>
}

/**
 * 会话打开后的档案钩子（F047 T018）：`session/new` 或 `session/resume` / `load` 成功之后、按轮模型 / 深度覆盖之前调用；
 * 返回的 `configOptions` 交会话采纳（undefined = 不变）。抛错即启动失败（protocol），不发首轮。
 */
export type AcpAfterOpen = (conn: AcpOpenedConnection, sessionId: string) => Promise<unknown>

/** 一次拉起的完整计划（档案产出，协议层照做）。 */
export interface AcpLaunchPlan {
  readonly argv: readonly string[]
  /** 最终进程环境：档案负责把隔离项**最后**合并（FR-010）。 */
  readonly env: Readonly<Record<string, string>>
  /** 需要从全部出站事件、诊断与日志里按值替换为 `***` 的值（口令等，DR-002）。 */
  readonly redact: readonly string[]
  /** 审批核验器（与拉起并行，`session/new` 回执之后、首轮之前用）；没有 = 不核验。 */
  readonly approvalGate?: Promise<AcpApprovalGate>
  /** 拉起前各步耗时（TR-001 首响分段），原样进诊断事件。 */
  readonly timings?: Readonly<Record<string, number>>
  /**
   * 本次拉起的禁用工具判定（F040 FR-007：随拉起的 CLI 版本而定）；给出即替代档案的 {@link AcpAgentProfile.isForbiddenToolCall}。
   */
  readonly isForbiddenToolCall?: (toolCall: AcpToolCallFacts) => string | undefined
  /**
   * 握手后核对 agent 身份（F040 FR-001：`initialize` 回执的 `agentInfo.version` 与本次拉起所按的版本不符 → 返回原因）。
   * 返回原因即以 `incompatible_version` 结束、不建会话、不发首轮。
   */
  readonly checkAgentInfo?: (agentInfo: { readonly name?: string; readonly version?: string } | undefined) => string | undefined
  /**
   * F041（#50）：握手之后、建会话之前的拉起后复核（如拉起前核验过的补丁 / hook 文件此刻是否仍未变）。返回原因即以
   * `protocol` 结束（隔离失败，与 OpenCode 2.x 隔离预检同口径；不是 agent 身份不符的 `incompatible_version`）、不建会话。
   */
  readonly postLaunchCheck?: () => string | undefined
  /**
   * 启动期（就绪前）进程退出时解读 stderr（F040 FR-001：参数不被认、打印帮助即退出）。返回原因即以 `incompatible_version`
   * 结束并替代缺省的 `process_exit` 文案；返回 undefined 照旧。
   */
  readonly explainEarlyExit?: (stderr: readonly string[]) => string | undefined
  /** 本次拉起所按的 CLI 主版本（F040 FR-008）。 */
  readonly launchMajor?: number
  /** 续接（`session/resume` / `load`）失败时解读原因（F040 FR-008）；返回原因即以 `incompatible_version` 结构化拒绝。 */
  readonly explainResumeFailure?: (reason: string) => string | undefined
  /**
   * 每轮发出 prompt 之前的检查（F040-CODE-027）：入参是本轮档位（续派带的；首轮与不带时 undefined = 拉起档）。
   * 返回的事件记到本轮执行上；抛 `ExecutorServiceError` 即本轮不发（首轮按启动失败结算，续派当场拒绝）。
   */
  readonly beforeTurn?: (tier: ApprovalTier | undefined) => Promise<ExecutorEventDraft | undefined>
  /**
   * 拒绝一次审批即以 cancelled 结束本轮的 agent（F040 FR-009）：给出时，满足条件的 cancelled 按正常结束结算，
   * 并以这段文案注明原因（档案给，协议层不出现 agent 名）。
   */
  readonly denyEndsTurnNote?: string
  /**
   * F040 FR-011：宿主工具通道。`text_block` = 不挂 MCP 桩，`handoff` 改由成员在回答末尾写交接块（OpenCode 2.x：
   * MCP 只能经 Code Mode 到达，而 Code Mode 关闭）；缺省 = 工具通道（挂桩）。
   */
  readonly hostToolChannel?: 'text_block'
  /**
   * F041：逐次审批的运行期闸（拉起时声明了「这些工具每次都先问」的档位才给）。某个 `toolCallId` 的**执行结果到达时**
   * （`tool_call_update` 带 `completed` / `failed` 或带输出正文），此前没收到同一 id 的 `session/request_permission`，
   * 且本函数对该调用（`tool_call` 首帧的标题、种类与 `locations`，{@link AcpToolCallFacts}）返回原因 → 以 `protocol` 结束本轮并结束进程。判定点只在结果帧
   * （正常顺序是 `tool_call` → `request_permission` → `tool_call_update`）；停止 / 已失败的轮次不判。
   */
  readonly unapprovedResult?: (toolCall: AcpToolCallFacts) => string | undefined
  /**
   * F041（T011 开发中补充）：审批摘要按「请求只带 `toolCallId`、shell 每条命令从会话目录起跑」的 agent 推导（dsh ACP）——请求不带
   * 入参时取同一 `toolCallId` 的 `tool_call` 首帧入参（命令、`file_path` / `path`）；`workdir` 给了即 `cwd_source = reported`
   * （相对路径按会话目录解析），没给则 cwd = 会话目录（ACP `session/new` 的 cwd，即派工目录）、`cwd_source = per_command`。
   * 缺省不开：OpenCode 等的首帧 `rawInput.cwd` 恒为会话目录、与实际起始目录可以不同，不得冒充调用的 cwd（F018 T007 O6）。
   */
  readonly approvalSubjectFromToolCall?: true
  /**
   * F041：`session/prompt` 被拒（JSON-RPC 错误）时的失败事件（档案按 agent 的报错文本分类，如限流 → `rate_limited`）；
   * 缺省 = `protocol`，原文前缀「session/prompt 失败」。
   */
  readonly promptFailure?: (error: unknown) => ExecutorEventDraft
  /** 会话打开后的钩子（见 {@link AcpAfterOpen}）；给出即替代档案的 {@link AcpAgentProfile.afterOpen}。 */
  readonly afterOpen?: AcpAfterOpen
  /**
   * F047：命中禁用工具即以 protocol 结算本轮并**结束进程**（缺省 = protocol + `session/cancel`、等回执结算）。给 agent 的禁用工具会在本轮之外
   * 异步运行时用（agy 的子代理 / 定时任务，T014）：只取消本轮挡不住它们。
   */
  readonly forbiddenEndsProcess?: true
}

/** 档案拉起前准备的入参。 */
export interface AcpLaunchInput {
  readonly workspace: string
  readonly callerEnv?: Readonly<Record<string, string>>
  /** 本次是续接（带 `resumeSessionId`）。 */
  readonly resuming?: boolean
  /** 续接时所有权记录里的拉起主版本（缺省 = 记录没有）。 */
  readonly recordedLaunchMajor?: number
  /** F040 T031：调用方选定的宿主工具通道；档案在计划定下后核对，不一致即 `incompatible_version`、不拉起。 */
  readonly expectedHostToolChannel?: 'tool' | 'text_block'
  /** F040-CODE-027：本次交付的审批档（拉起档；缺省 = 记录值 / 标准档，由共享层决定）。 */
  readonly approvalTier?: ApprovalTier
}

/**
 * ACP agent 档案：协议层唯一的扩展点（design §2）。第二个 ACP agent 只需再实现一个档案与一个执行器插件。
 */
export interface AcpAgentProfile {
  /** 描述符（`protocolFamily` 必须是 `acp`，除非 {@link acpTransport}）。 */
  readonly descriptor: ExecutorDescriptor
  /**
   * 描述符的协议族不是 `acp`、但线上协议就是 ACP（如自有协议族的 agent 以 ACP stdio 服务运行，F041）：给 `true` 才被协议层接受。
   * 协议层只认这一位，不认 agent 名（SC-002）。
   */
  readonly acpTransport?: true
  /**
   * 会话配置值的翻译（F041）：Orkest 的模型 / 深度值 → agent 广告里的原值（如模型值是不透明的 JSON）。返回 undefined =
   * 广告里没有对应值 → 结构化 `unsupported`，不发一个 agent 没广告的值。缺省 = 原样。
   * @param category - `model` / `thought_level`。
   * @param configOptions - 会话当前的 `configOptions`（原样）。
   */
  toConfigValue?(category: 'model' | 'thought_level', value: string, configOptions: unknown): string | undefined
  /** 给用户看的执行器名（置灰文案「<名> 不支持…」，UX-001）。 */
  readonly displayName: string
  /** 接管必须有记录的工作目录。 */
  readonly requiresRecordedWorkspace: boolean
  /** 持久授权类选项（`allow_always` / `reject_always`）的置灰原因（UX-002）。 */
  readonly persistentApprovalUnavailable: string
  /** 宿主工具在该 agent 里的工具名前缀（MCP server 名 `orkest` 的呈现方式，如 `orkest_`）；缺省 = 不接宿主工具。 */
  readonly hostToolPrefix?: string
  probe(): Promise<AdapterProbe>
  runtimeInfo(probe: AdapterProbe): Promise<AdapterRuntimeInfo>
  /** 拉起前准备：解析载体（不可用即抛 `ExecutorServiceError`）、生成进程环境与脱敏值、启动并行的审批规则表。 */
  prepareLaunch(input: AcpLaunchInput): Promise<AcpLaunchPlan>
  /** 命中即 `protocol` 失败（如被强制关闭却仍被调用的提问工具，FR-010）；入参是 `tool_call` 的首帧。 */
  isForbiddenToolCall?(toolCall: AcpToolCallFacts): string | undefined
  /** 会话回执带回当前模型的 `thought_level` 可选值（F040 FR-005；值为 agent 原值）。 */
  onSessionEfforts?(model: string, efforts: readonly string[], launchMajor: number | undefined): void
  /** 重新读取深度目录（F040 IR-001；`model` 缺省 = 全部）。 */
  refreshModelEfforts?(model?: string): Promise<ModelEffortsRefresh>
  /** 会话打开后的钩子（见 {@link AcpAfterOpen}；如 agy 在这里设 `mode`、并从回执取续接时缺的 `configOptions`）。 */
  afterOpen?: AcpAfterOpen
}

/** 时限（spike 实测值，design §5）；测试可整体覆盖。 */
export interface AcpTimeouts {
  readonly handshakeMs: number
  readonly sessionMs: number
  /** 在飞轮次**无任何进展**的预算（等用户审批期间不计）；超出即 `session/cancel`。 */
  readonly turnIdleMs: number
  /** 取消后等回执的预算；超出即 `protocol` 并回收进程。 */
  readonly cancelMs: number
}

export const DEFAULT_TIMEOUTS: AcpTimeouts = Object.freeze({ handshakeMs: 60_000, sessionMs: 90_000, turnIdleMs: 300_000, cancelMs: 60_000 })

/** 宿主工具挂载（预检已由适配器发起）。 */
export interface AcpHostToolMount {
  readonly names: readonly string[]
  /** 预检结论；通过才把 `mcpServer` 放进 `mcpServers`。 */
  readonly preflight: Promise<{ readonly ok: boolean; readonly reason?: string }>
  readonly mcpServer: { readonly name: string; readonly command: string; readonly args: readonly string[]; readonly env: readonly { readonly name: string; readonly value: string }[] }
  readonly onCall: (call: AdapterHostToolCall) => Promise<HostToolVerdict>
}

export interface AcpSessionOptions {
  readonly executorId: ExecutorId
  readonly process: AcpProcessLike
  readonly workspace: string
  readonly prompt: string
  readonly resumeSessionId?: string
  readonly model?: string
  readonly effort?: string
  readonly displayName: string
  readonly persistentApprovalUnavailable: string
  readonly hostToolPrefix?: string
  readonly isForbiddenToolCall?: (toolCall: AcpToolCallFacts) => string | undefined
  readonly redact: readonly string[]
  readonly approvalGate?: Promise<AcpApprovalGate>
  readonly checkAgentInfo?: AcpLaunchPlan['checkAgentInfo']
  readonly postLaunchCheck?: AcpLaunchPlan['postLaunchCheck']
  readonly explainEarlyExit?: AcpLaunchPlan['explainEarlyExit']
  readonly launchMajor?: number
  readonly explainResumeFailure?: AcpLaunchPlan['explainResumeFailure']
  readonly beforeTurn?: AcpLaunchPlan['beforeTurn']
  readonly denyEndsTurnNote?: string
  /** 逐次审批的运行期闸（见 {@link AcpLaunchPlan.unapprovedResult}）。 */
  readonly unapprovedResult?: AcpLaunchPlan['unapprovedResult']
  /** 审批摘要按首帧入参与会话目录推导（见 {@link AcpLaunchPlan.approvalSubjectFromToolCall}）。 */
  readonly approvalSubjectFromToolCall?: true
  /** `session/prompt` 被拒时的失败事件（见 {@link AcpLaunchPlan.promptFailure}）。 */
  readonly promptFailure?: AcpLaunchPlan['promptFailure']
  /** 会话打开后的钩子（见 {@link AcpAfterOpen}）。 */
  readonly afterOpen?: AcpAfterOpen
  /** 命中禁用工具即结束进程（见 {@link AcpLaunchPlan.forbiddenEndsProcess}）。 */
  readonly forbiddenEndsProcess?: true
  /** 会话回执里当前模型的 `thought_level` 可选值（同一模型同一列表只报一次）。 */
  readonly onSessionEfforts?: (model: string, efforts: readonly string[]) => void
  /** 会话配置值的翻译（档案给，见 {@link AcpAgentProfile.toConfigValue}）。 */
  readonly toConfigValue?: (category: 'model' | 'thought_level', value: string, configOptions: unknown) => string | undefined
  readonly hostTools?: AcpHostToolMount
  /** F040 FR-011：文本交接通道（与 `hostTools` 互斥，适配器按计划二选一）。 */
  readonly textHandoff?: AcpTextHandoff
  readonly timings?: Readonly<Record<string, number>>
  readonly timeouts?: Partial<AcpTimeouts>
}

