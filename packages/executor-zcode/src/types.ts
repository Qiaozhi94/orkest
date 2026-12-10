/**
 * `executor-zcode` 的类型面（F008 design §2）。
 *
 * 三个冻结接口（`AdapterOpenInput` / `ExecutorSession` / `ExecutorAdapter`）的 owner 是插件 `executor-shared`，
 * 不能被 value-import（CLAUDE.md 静默失效清单第 5 条），因此这里**按字段镜像**（与 `executor-acp/src/types.ts` 同一做法）：
 * 形状漂移时插件的 `register(adapter)` 调用点会在编译期变红（`tests/structure.test.ts`）。
 */

import type {
  AdapterProbe,
  AdapterRuntimeInfo,
  ApprovalResponse,
  ApprovalTier,
  ExecutorDescriptor,
  ExecutorEvent,
  ExecutorId,
  HostToolCall,
  HostToolSpec,
  HostToolVerdict,
  SessionRef,
} from '@qiaozhi/orkest-contracts'

/** 起一次执行（镜像 `executor-shared` 的 `AdapterOpenInput`）。 */
export interface AdapterOpenInput {
  readonly executionId: string
  readonly workspace: string
  readonly prompt: string
  readonly model?: string
  readonly effort?: string
  readonly configId?: string
  readonly resumeSessionId?: string
  readonly env?: Readonly<Record<string, string>>
  readonly approvalTier?: ApprovalTier
  readonly hostTools?: readonly HostToolSpec[]
  readonly onHostToolCall?: (call: AdapterHostToolCall) => Promise<HostToolVerdict>
}

/** 适配器上报的一次宿主工具调用（镜像；`executionId` / `callSeq` 由共享层盖章）。 */
export type AdapterHostToolCall = Pick<HostToolCall, 'toolName' | 'args' | 'via'>

/** 按轮覆盖（镜像 `TurnOverrides`）。 */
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
  steer(message: string): Promise<void>
  stop(): Promise<void>
  approve(response: ApprovalResponse): Promise<void>
  continue(prompt: string, overrides?: TurnOverrides): Promise<void>
  dispose(): Promise<void>
}

/** 适配器（镜像 `ExecutorAdapter`；zcode 不提供 `openSealed`，spec Q-004）。 */
export interface ExecutorAdapter {
  readonly descriptor: ExecutorDescriptor
  readonly requiresRecordedWorkspace?: boolean
  probe(): Promise<AdapterProbe>
  runtimeInfo(probe: AdapterProbe): Promise<AdapterRuntimeInfo>
  open(input: AdapterOpenInput): Promise<ExecutorSession>
}

/** 时限；测试可整体覆盖。 */
export interface ZcodeTimeouts {
  /** `session/create` / `session/resume`（内部会反向请求偏好，服务端 15s 硬限）。 */
  readonly sessionMs: number
  /** 只读 / 设置类请求（`subscribe`、`send` 的回执、`setThoughtLevel`、`read`）。 */
  readonly requestMs: number
  /** 单轮无事件空闲超时（NFR-001，缺省 15 分钟；待应答期间暂停）。 */
  readonly turnIdleMs: number
  /** 关 stdin 后等自行退出的宽限，超出即强杀进程组。 */
  readonly terminateGraceMs: number
  /** 工具入参补取（`session/read`）的预算。 */
  readonly inputFetchMs: number
  /** 私有会话库出现的等待上限（Q14B：一拉起即出现；超时即隔离失效）。 */
  readonly privateDbMs: number
}

export const DEFAULT_TIMEOUTS: ZcodeTimeouts = Object.freeze({
  sessionMs: 90_000,
  requestMs: 60_000,
  turnIdleMs: 900_000,
  terminateGraceMs: 5_000,
  inputFetchMs: 5_000,
  privateDbMs: 5_000,
})
