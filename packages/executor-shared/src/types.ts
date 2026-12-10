/**
 * 适配器 ⇄ 共享层 的冻结接口（design §2 的职责表）。
 *
 * 分工是硬边界：
 * - **适配器**拥有协议（握手序列、方法名、帧形状、审批帧、状态机）。
 * - **`executor-shared`** 拥有机制（Agent face、会话所有权与接管、投递纪律、遥测），
 *   并且是唯一把事件写进 dsh session 的地方（路径①）。
 * - **`runner-local`** 拥有进程（spawn / 回收 / 输出捕获，经 `ctx.subprocess`）。
 *
 * 适配器**不写 session、不注册 agent**：它只交出（a）描述符与探测结果，（b）一个
 * {@link ExecutorSession} 句柄。共享层据此完成呈现与控制。
 *
 * 硬约束（design §2，评审可机械检查）：本包内**不得出现按协议族分支的代码**——
 * 需要 `if (protocolFamily === 'codex_app_server')` 即说明该逻辑属于适配器。
 */

import type { EffectiveConfigItem,
  AdapterProbe,
  AdapterRuntimeInfo,
  ApprovalResponse,
  ApprovalTier,
  CapabilityBits,
  ExecutorDescriptor,
  HostToolCall,
  HostToolSpec,
  HostToolVerdict,
  ExecutorEvent,
  ExecutorId,
  SessionRef,
  InputAnswer,
  ModelEffortsRefresh,
} from '@qiaozhi/orkest-contracts'

/** 起一次执行（新会话或续接已有 CLI 会话）。 */
export interface AdapterOpenInput {
  /** 本次执行的稳定 id（贯穿遥测与日志）。 */
  readonly executionId: string
  /** CLI 的工作目录。 */
  readonly workspace: string
  /** 第一轮的用户提示。 */
  readonly prompt: string
  /** 执行组合：模型 / 深度 / 接入配置；**由调用方显式给定，绝不从历史推断**。 */
  readonly model?: string
  readonly effort?: string
  readonly configId?: string
  /** 复用已有 CLI 侧会话（`thread/resume`、`--resume`）：接管与续派用。 */
  readonly resumeSessionId?: string
  /**
   * 续接时所有权记录里的拉起主版本（F040 FR-008；只有记过的执行器才有）。缺省 = 记录没有（F040 之前的旧记录）——
   * 由适配器解读（OpenCode：缺省按 1.x 创建处理）。
   */
  readonly recordedLaunchMajor?: number
  /** 额外的进程环境（API key 只经这里注入，不落盘、不进日志）。 */
  readonly env?: Readonly<Record<string, string>>
  /**
   * 本次拉起的审批档（F018 IR-004）：共享层**总是填**——首次 open 取请求值（缺省 `standard`），接管 / 复活取
   * `takeover` 的 `opts`、不带时取所有权记录的 `launch_approval_tier`（缺省 `standard`）。随进程生效的策略
   * （Claude 严格档的 `permissions.ask`）以它为准；共享层把同一个值写进 `launch_approval_tier`。可选只为兼容直接构造入参的旧用例。
   */
  readonly approvalTier?: ApprovalTier
  /**
   * F040 T031 / FR-011：调用方渲染提示时选定的宿主工具通道（`tool` / `text_block`）；只用于 start（续用取拉起进程的实际通道，
   * 不加期望值）。适配器在拉起计划定下后核对，不一致即 `incompatible_version`、不拉起。缺省 = 不核对（未登记宿主工具 / 旧调用方）。
   */
  readonly expectedHostToolChannel?: 'tool' | 'text_block'
  /**
   * 宿主工具（F005 T030）：服务级登记时由共享层填入，未登记时**不出现这两个键**。
   * 适配器声明它们、把模型的调用交给 `onHostToolCall`、把判定回给模型；不知道任何工具的语义。
   */
  readonly hostTools?: readonly HostToolSpec[]
  readonly onHostToolCall?: (call: AdapterHostToolCall) => Promise<HostToolVerdict>
}

/**
 * 一次性封闭执行的打开入参（F005 T031，design DQ-004 / DQ-013 / DQ-014）：除 `hostTools` 外无任何工具，挡读也挡写。
 * `workspace` 是共享层新建的空临时目录，进程释放后由共享层删除。
 */
export interface AdapterSealedOpenInput {
  readonly workspace: string
  readonly prompt: string
  readonly model?: string
  readonly effort?: string
  readonly configId?: string
  readonly hostTools: readonly HostToolSpec[]
  readonly onHostToolCall: (call: AdapterHostToolCall) => Promise<HostToolVerdict>
}

/** 封闭形态被越界时适配器发的 `error.code`（定义在 contracts：适配器不依赖本包，见各适配器 `types.ts` 的镜像约定）。 */
export { SEALED_VIOLATION_CODE } from '@qiaozhi/orkest-contracts'

/** 适配器上报的一次宿主工具调用：`executionId` 与 `callSeq` 由共享层按会话盖章。 */
export type AdapterHostToolCall = Pick<HostToolCall, 'toolName' | 'args' | 'via' | 'source'>

/**
 * 一个由适配器管理的执行会话：协议连接 + 控制面 + 统一事件流。
 *
 * 生命周期：`open()` 返回即代表**已受理**（进程已拉起或已在握手中），不承诺轮到终态；
 * 轮次终态只由 `events` 里的 `turn_completed` / `error` 给出（R-001 回灌第 2 条）。
 */
export interface ExecutorSession {
  readonly checkCodexAccount?: () => Promise<'ready' | 'restart'>
  readonly executorId: ExecutorId
  /** CLI 侧会话标识（codex 的 thread id / claude 的 session id）。 */
  readonly sessionRef: SessionRef
  /** 统一事件流；迭代结束代表进程退出。 */
  readonly events: AsyncIterable<ExecutorEvent>
  /**
   * 本进程**声明了**哪些宿主工具（F005 T030）：拉起时就知道，不等 CLI 报告——Core 写交付 intent 时
   * Claude 的 init 帧可能还没到。声明不了（Codex 经 `thread/resume` 拉起）或没带工具 → `undefined`。
   */
  readonly hostToolsDeclared?: readonly string[]
  /**
   * F040 FR-011 / T031：拉起计划决定的宿主工具通道（`text_block` = 回答末尾交接块，OpenCode 2.x）；缺省 = 工具通道。
   * 共享层在 `opened()` 时同步记进 `hostToolsOf`——续用路径先拉起、后渲染，提示按它给，不等可用性事件。
   */
  readonly hostToolChannel?: 'text_block'
  /** 本次拉起所按的 CLI 主版本（F040 FR-008；适配器给出才有）：共享层写进所有权记录的 `launch_major`。 */
  readonly launchMajor?: number
  /** 引导追加：不可投递时**立即抛结构化拒绝**，不得内部缓存。 */
  steer(message: string): Promise<void>
  /** 停止当前轮；随后事件流应给出停止终态。 */
  stop(): Promise<void>
  /** 回送审批决定。 */
  approve(response: ApprovalResponse): Promise<void>
  /** 回送对提问的作答 / 跳过（F008 IR-003）。可选：没有 = 该执行器不支持作答（共享层结构化拒绝 `unsupported`）。 */
  answerInput?(answer: InputAnswer): Promise<void>
  /**
   * 同一会话再起一轮（追加到 `events` 的下一个 `turn_completed` 为止）。
   *
   * `overrides` 是**按轮**覆盖的模型 / 深度：不支持的适配器必须抛结构化 `unsupported`，
   * **不得静默忽略**（检视 F002-CODE-004：忽略了还照样返回受理回执，用户以为换了模型）。
   */
  continue(prompt: string, overrides?: TurnOverrides): Promise<void>
  /**
   * F014（design §5「空闲回收」）：回收空闲进程——结束进程但**不报失败、不改所有权**，事件流只以 `status: exited` 收尾；
   * 等 `exited` 发出后才返回，进程已退出时幂等。缺省 = 该执行器不支持回收（共享层不回收它的成员）。
   */
  recycle?(): Promise<void>
  /** 释放进程与协议连接（幂等）。 */
  dispose(): Promise<void>
}

/** 按轮覆盖的执行组合要素（模型 / 深度）与本轮的审批档。 */
export interface TurnOverrides {
  readonly model?: string
  readonly effort?: string
  /**
   * 本次交付的审批档（F018 IR-004）：服务面的续派**总是带**（缺省 `standard`），dsh 自己的 followup 不带。
   * 与模型 / 深度不同，它**不受「不支持就抛 unsupported」约束**：能逐轮下发的适配器（Codex 的 `turn/start`）按它下发；
   * 档位随进程生效的适配器（Claude）照旧按启动档跑、忽略它——Core 比对 `launch_approval_tier` 提示「当前进程仍按旧策略」。
   */
  readonly approvalTier?: ApprovalTier
}

/** 适配器：一个协议族一个实现。 */
export interface ExecutorAdapter {
  readonly checkCodexAccount?: (workspace: string) => Promise<void>
  readonly codexLogin?: NonNullable<import('@qiaozhi/orkest-contracts').ExecutorService['codexLogin']>
  readonly codexAuthRevision?: () => number
  /** 注册的描述符（能力位是候选，探测值优先）。 */
  readonly descriptor: ExecutorDescriptor
  /**
   * 接管必须有记录的工作目录（F007 FR-007）：ACP 的 `session/resume` / `load` 都按 cwd 定位会话。
   * 为 true 且所有权记录缺 `workspace` 时，接管在拉起进程之前明确失败。缺省 false（Codex / Claude 沿用 `process.cwd()`）。
   */
  readonly requiresRecordedWorkspace?: boolean
  /** 运行时探测：CLI 路径 / 版本 / 登录 / 额度 / 能力位（含 `approvals_active`）。 */
  probe(options?: { readonly force?: boolean }): Promise<AdapterProbe>
  /** F014 FR-012：插件当前生效的配置（只读呈现）。 */
  /** F013 起可以是 getter，运行时视图每次现取（配置热改后随之更新）。 */
  readonly effectiveConfig?: readonly EffectiveConfigItem[] | (() => readonly EffectiveConfigItem[])
  /** 把探测结果转成运行时信息（含适配器专属口径说明）。 */
  runtimeInfo(probe: AdapterProbe, publish?: (info: AdapterRuntimeInfo) => void): Promise<AdapterRuntimeInfo>
  /** 起会话并受理第一轮。 */
  open(input: AdapterOpenInput): Promise<ExecutorSession>
  /** 重新读取深度目录（F040 IR-001）；不维护深度目录的适配器不实现。 */
  refreshModelEfforts?(model?: string): Promise<ModelEffortsRefresh>
  /**
   * 起一次封闭执行（F005 T031）：不登记所有权、不写会话日志、不进接管。没有实现 = 不支持封闭形态，
   * 协调调用以 `sealed_failed` 结束，**不得**退回 `open`。
   */
  openSealed?(input: AdapterSealedOpenInput): Promise<ExecutorSession>
}

/** 适配器在注册表里的可见视图（含生效能力位）。 */
export interface RegisteredAdapter {
  readonly adapter: ExecutorAdapter
  readonly capabilities: CapabilityBits
}

/** 适配器工厂：注册时调用一次，返回探测与执行入口。 */
export type ExecutorAdapterFactory = () => ExecutorAdapter
