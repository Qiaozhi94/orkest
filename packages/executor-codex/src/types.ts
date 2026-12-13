/**
 * `@qiaozhi/orkest-executor-codex` 的公共词汇表。
 *
 * **冻结接口的镜像**：`AdapterOpenInput` / `ExecutorSession` / `ExecutorAdapter` 与
 * `packages/executor-shared/src/types.ts` 逐字段一致。本包不 value-import 也不 type-import
 * 共享层——`dependencies` 只有 `contracts`、`runner-local`（只取类型与 runner 服务）与库包 `cli-detection`（本包是插件，共享层是另一个
 * 工程师正在收尾的库；两侧靠**结构类型**对齐，任何一侧改字段都会在 `npm run typecheck`
 * 的 smoke 用例上变红）。除 `inFlightDeliveries` 这个**追加的可选诊断成员**外没有加字段；F018 的
 * `approvalTier`（open 入参与逐轮覆盖项）是共享层同步追加的可选字段，本侧先按可选读取。
 */

import { CODEX_FAMILY_ID } from '@qiaozhi/orkest-contracts'
import type {
  AdapterProbe,
  AdapterRuntimeInfo,
  ApprovalResponse,
  ApprovalTier,
  ExecutorDescriptor,
  ExecutorEvent,
  HostToolCall,
  HostToolSpec,
  HostToolVerdict,
  SessionRef,
} from '@qiaozhi/orkest-contracts'
import type { LocalRunner } from '@qiaozhi/orkest-runner-local'
import type { PrivateCodexAccount } from './private-account.ts'

/** 起一次执行（镜像 `executor-shared/src/types.ts`）。 */
export interface AdapterOpenInput {
  /** 本次执行的稳定 id（贯穿遥测与日志）。 */
  readonly executionId: string
  /** CLI 的工作目录。 */
  readonly workspace: string
  /** 第一轮的用户提示；为空且带 `resumeSessionId` 时表示只续接会话。 */
  readonly prompt: string
  readonly model?: string
  readonly effort?: string
  readonly configId?: string
  readonly resumeSessionId?: string
  /** 额外的进程环境（API key 只经这里注入，不落盘、不进日志）。 */
  readonly env?: Readonly<Record<string, string>>
  /** 宿主工具（F005 T005）：`thread/start` 声明为 `dynamicTools`；调用经 `item/tool/call` 交给回调。 */
  readonly hostTools?: readonly HostToolSpec[]
  readonly onHostToolCall?: (call: AdapterHostToolCall) => Promise<HostToolVerdict>
  /**
   * 本次交付的任务审批档（F018 IR-004）：决定 `thread/start|resume` 与首轮 `turn/start` 的 `approvalPolicy`；
   * 缺省按 `standard`（契约 `DEFAULT_APPROVAL_TIER`）。
   */
  readonly approvalTier?: ApprovalTier
}

/**
 * 按轮覆盖项（镜像 `executor-shared` 的 `TurnOverrides`）：模型 / 深度不传时沿用会话默认值；
 * `approvalTier`（F018）是**本轮请求**的档位，不传按 `standard`，不沿用上一轮（契约：不带档位的请求按缺省档解读）。
 */
export interface CodexTurnOverrides {
  readonly model?: string
  readonly effort?: string
  readonly approvalTier?: ApprovalTier
}

/** 一次性封闭执行的打开入参（镜像 `executor-shared/src/types.ts`；F005 T007）。 */
export interface AdapterSealedOpenInput {
  readonly workspace: string
  readonly prompt: string
  readonly model?: string
  readonly effort?: string
  readonly configId?: string
  readonly hostTools: readonly HostToolSpec[]
  readonly onHostToolCall: (call: AdapterHostToolCall) => Promise<HostToolVerdict>
}

/** 适配器上报的一次宿主工具调用（镜像；`executionId` / `callSeq` 由共享层盖章）。 */
export type AdapterHostToolCall = Pick<HostToolCall, 'toolName' | 'args' | 'via'>

/** 一个 codex 执行会话（镜像 + 一个追加的诊断成员）。 */
export interface ExecutorSession {
  readonly checkCodexAccount?: () => Promise<'ready' | 'restart'>
  readonly executorId: string
  /** CLI 侧会话标识（codex 的 thread id）。 */
  readonly sessionRef: SessionRef
  /** 统一事件流；迭代结束代表进程退出。 */
  readonly events: AsyncIterable<ExecutorEvent>
  /** 本进程声明了哪些宿主工具（F005 T005）：`thread/resume` 拉起声明不了 → undefined。 */
  readonly hostToolsDeclared?: readonly string[]
  steer(message: string): Promise<void>
  stop(): Promise<void>
  approve(response: ApprovalResponse): Promise<void>
  continue(prompt: string, overrides?: CodexTurnOverrides): Promise<void>
  /** F014：回收空闲进程（不报失败，见 `executor-shared` 的 `ExecutorSession.recycle`）。 */
  recycle?(): Promise<void>
  dispose(): Promise<void>
  /**
   * 追加诊断成员（冻结接口之外）：当前在途的投递数。
   * 它存在的唯一理由是让「适配器内部不缓存待投递消息」这条不变量可断言——
   * 拒绝之后它必须是 0，因为本适配器没有任何待发队列。
   */
  readonly inFlightDeliveries?: number
}

/** 适配器（镜像）。 */
export interface ExecutorAdapter {
  readonly checkCodexAccount?: (workspace: string) => Promise<void>
  readonly requiresRecordedWorkspace?: boolean
  readonly codexLogin?: NonNullable<import('@qiaozhi/orkest-contracts').ExecutorService['codexLogin']>
  readonly codexAuthRevision?: () => number
  readonly descriptor: ExecutorDescriptor
  probe(): Promise<AdapterProbe>
  runtimeInfo(probe: AdapterProbe, publish?: (info: AdapterRuntimeInfo) => void): Promise<AdapterRuntimeInfo>
  open(input: AdapterOpenInput): Promise<ExecutorSession>
  /** 一次性封闭执行（F005 T007）：三层封闭，建立或核验失败即抛错，不降级执行。 */
  openSealed?(input: AdapterSealedOpenInput): Promise<ExecutorSession>
}

/** 本包的适配器：在冻结面之上追加「释放全部会话」（插件卸载不留孤儿进程）。 */
export interface CodexAdapter extends ExecutorAdapter {
  /** 释放本适配器打开的全部会话（幂等）。 */
  disposeAll(): Promise<void>
  openSealed(input: AdapterSealedOpenInput): Promise<ExecutorSession>
}

/** codex 的审批策略（`AskForApproval` 的常用取值，0.154.0 schema）。 */
export type CodexApprovalPolicy = 'untrusted' | 'on-request' | 'never'

/** codex 的沙箱策略（`SandboxMode`）。 */
export type CodexSandbox = 'read-only' | 'workspace-write' | 'danger-full-access'

/** 工厂配置（`createCodexAdapter`）。 */
export interface CodexAdapterOptions {
  readonly onAccountChanged?: () => void
  /** 普通成员新建或续接 thread 时输出一条审批配置诊断。 */
  readonly logApproval?: (line: string) => void
  /** 本机运行时：**进程一律经它**（`runner-local` → `ctx.subprocess`），本包不 spawn。 */
  readonly runner: LocalRunner
  /** 执行器 id；缺省 `codex`。给第二个实例（测试 / 多配置）留口。 */
  readonly executorId?: string
  readonly privateAccount?: PrivateCodexAccount
  /** CLI 绝对路径；显式给出时优先于 `CODEX_BIN` 与 PATH。 */
  readonly cliPath?: string
  /** 已验证版本范围（NFR-005）：超出范围时 `runtimeInfo.versionWarning` 非空。 */
  readonly verifiedRange?: string
  /** 进程环境（API key 只经这里注入，不读不复制凭据文件）。 */
  readonly env?: Readonly<Record<string, string>>
  /** `thread/start|resume` 的沙箱策略；缺省 `workspace-write`。审批策略不在这里：按每次请求的审批档下发（F018）。 */
  readonly sandbox?: CodexSandbox
  /** 默认模型（调用方显式给定，绝不从历史推断）。 */
  readonly model?: string
  /** 默认推理深度。 */
  readonly effort?: string
  /** 时钟注入（测试用）。 */
  readonly now?: () => number
  /** stop 之后多久轮次仍未结束就结束进程（缺省 10s，见 `stop-escalation.ts`）。 */
  readonly stopEscalationMs?: number
}

/** 默认执行器 id。 */
export const CODEX_EXECUTOR_ID = CODEX_FAMILY_ID

/** 拥有该适配器的包名（描述符审计字段）。 */
export const CODEX_OWNER_PACKAGE = '@qiaozhi/orkest-executor-codex'

/** 指向 codex 可执行文件的环境变量（与 F001 spike / runner-local 的探测顺序一致）。 */
export const CODEX_BIN_ENV = 'CODEX_BIN'

/** 已验证的 codex CLI 版本范围（F001 实测基线 0.154.0 落在其中）。 */
export const CODEX_VERIFIED_RANGE = '>=0.150.0 <0.200.0'

/** 缺省沙箱策略：与 F001 主场景一致。 */
export const DEFAULT_SANDBOX: CodexSandbox = 'workspace-write'

/** 探测结论的缓存时长（`probe()` 与 `runtimeInfo()` 连用时避免重复跑 `--version`）。 */
export const DETECTION_TTL_MS = 60_000
