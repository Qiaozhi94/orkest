/**
 * 本包的类型面（T020–T023）。
 *
 * 三个冻结接口（`AdapterOpenInput` / `ExecutorSession` / `ExecutorAdapter`）的 owner 是
 * `@qiaozhi/orkest-executor-shared`。本包的冻结依赖清单只有 contracts + runner-local（只取类型与 runner 服务），
 * 外加无 `apply` 的库包 host-tools-stub / cli-detection（F033 D-015 起检测映射从 cli-detection 取），
 * 因此这里**按字段镜像**它们：字段与语义逐条对齐，共享层在注册点按结构类型接收本适配器。
 * 若共享层调整形状，调用点（registry 的 `register`）会在编译期变红——这是本包刻意保留的
 * 一致性检查点（偏差见 README「已知偏差」）。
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
  TokenUsage,
} from '@qiaozhi/orkest-contracts'
import type { LocalRunner, ManagedProcess } from '@qiaozhi/orkest-runner-local'

import type { ClaudeQuotaSource } from './quota.ts'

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
  /** 宿主工具（F005 T006）：经 `--mcp-config` 挂随包分发的桩；`mcp__orkest__*` 的 `can_use_tool` 交给回调。 */
  readonly hostTools?: readonly HostToolSpec[]
  readonly onHostToolCall?: (call: AdapterHostToolCall) => Promise<HostToolVerdict>
  /**
   * 本次交付的任务审批档（F018 IR-004）：拉起进程时决定是否注入严格档的 `permissions.ask`。共享层的 open 输入可能尚未带这个键，
   * 按可选读取，缺省 `standard`。
   */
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

/** 一个由适配器管理的执行会话（镜像 `executor-shared` 的 `ExecutorSession`）。 */
export interface ExecutorSession {
  readonly executorId: ExecutorId
  readonly sessionRef: SessionRef
  readonly events: AsyncIterable<ExecutorEvent>
  /** 本进程声明了哪些宿主工具（F005 T006）；没带工具 → undefined。 */
  readonly hostToolsDeclared?: readonly string[]
  steer(message: string): Promise<void>
  stop(): Promise<void>
  approve(response: ApprovalResponse): Promise<void>
  continue(prompt: string, overrides?: { readonly model?: string; readonly effort?: string; readonly approvalTier?: ApprovalTier }): Promise<void>
  /** F014：回收空闲进程（不报失败，见 `executor-shared` 的 `ExecutorSession.recycle`）。 */
  recycle?(): Promise<void>
  dispose(): Promise<void>
}

/** 适配器（镜像 `executor-shared` 的 `ExecutorAdapter`）。 */
export interface ExecutorAdapter {
  readonly descriptor: ExecutorDescriptor
  probe(options?: { readonly force?: boolean }): Promise<AdapterProbe>
  runtimeInfo(probe: AdapterProbe): Promise<AdapterRuntimeInfo>
  open(input: AdapterOpenInput): Promise<ExecutorSession>
  /** 一次性封闭执行（F005 T007）：除宿主工具外无任何工具；建立失败即抛错、运行期越界报 `SEALED_VIOLATION_CODE`。 */
  openSealed?(input: AdapterSealedOpenInput): Promise<ExecutorSession>
}

/** 装配入参（T102 的 smoke 与插件行共用这一条路径）。 */
export interface ClaudeAdapterOptions {
  /** 本机运行时（进程一律经它，绝不 `node:child_process`）。 */
  readonly runner: LocalRunner
  /** CLI 绝对路径；缺省走 `CLAUDE_BIN` → PATH 查找。 */
  readonly cliPath?: string
  /** 已验证版本范围（`>=2.1.0 <2.2.0` 形态）；低于/高于范围只告警，不自动降级协议。 */
  readonly verifiedRange?: string
  /** 追加到进程环境（API key 只经这里注入，不落盘、不进日志）。 */
  readonly env?: Readonly<Record<string, string>>
  /**
   * 追加到 argv 尾部的逃生口（例如验收探针用的 `--restricted`）。
   *
   * 必需 flag 仍由 {@link buildClaudeArgs} 保证在前，且断言的是完整 argv；
   * 该选项只影响**调用方显式传入**的那次会话，不改变 probe 的能力判定。
   */
  readonly extraArgs?: readonly string[]
  /**
   * Claude 存放会话的根目录（缺省 `~/.claude/projects`）。封闭执行结束后要删掉 CLI 按临时 cwd 建出的空目录；
   * 测试注入临时目录，绝不碰用户真实的会话目录。
   */
  readonly claudeProjectsDir?: string
  /**
   * F014 FR-007：订阅额度只读读取器（`createClaudeQuotaReader`）。插件入口总是传真实读取器；缺省 = 不读额度
   *（测试与冒烟不碰真实凭据与网络），`rate_limits` 探测为 false 并写明原因。
   */
  readonly quota?: ClaudeQuotaSource
  /** stop 之后多久轮次仍未结束就结束进程（缺省 10s，见 `stop-escalation.ts`）。 */
  readonly stopEscalationMs?: number
}

/** claude content block 的实测形状（只声明用到的字段）。 */
export interface ClaudeContentBlock {
  readonly type?: string
  readonly text?: string
  readonly thinking?: string
  readonly id?: string
  readonly name?: string
  readonly input?: unknown
  readonly tool_use_id?: string
  readonly content?: unknown
  readonly is_error?: boolean
  readonly [key: string]: unknown
}

/** claude 的用量字段（含缓存两段，`toTokenUsage` 会求和）。 */
export interface ClaudeUsage {
  readonly input_tokens?: number
  readonly output_tokens?: number
  readonly cache_creation_input_tokens?: number
  readonly cache_read_input_tokens?: number
}

/**
 * claude stream-json 的一帧。
 *
 * 顶层 `type` 的实测集合（claude 2.1.274）：`system` / `assistant` / `user` / `result` /
 * `rate_limit_event` / `control_request` / `control_response` / `control_cancel_request`，
 * 以及 `--include-partial-messages` 下的 `stream_event`。
 */
export interface ClaudeFrame {
  readonly type?: string
  readonly subtype?: string
  readonly session_id?: string
  readonly uuid?: string
  readonly message?: {
    readonly role?: string
    readonly content?: string | readonly ClaudeContentBlock[]
    readonly model?: string
    readonly usage?: ClaudeUsage
  }
  readonly content?: string | readonly ClaudeContentBlock[]
  readonly request?: {
    readonly subtype?: string
    readonly tool_name?: string
    readonly input?: unknown
    readonly tool_use_id?: string
    readonly [key: string]: unknown
  }
  readonly request_id?: string
  readonly response?: {
    readonly subtype?: string
    readonly request_id?: string
    readonly response?: unknown
  }
  readonly usage?: ClaudeUsage
  /** result 帧的按模型用量（F014 T016：取 `contextWindow` 算上下文占用；实录形态见 spikes/skill-scope）。 */
  readonly modelUsage?: Readonly<Record<string, { readonly inputTokens?: number; readonly cacheReadInputTokens?: number; readonly cacheCreationInputTokens?: number; readonly contextWindow?: number }>>
  readonly result?: string
  readonly is_error?: boolean
  readonly terminal_reason?: string
  readonly stop_reason?: string
  /** `rate_limit_event` 帧（BUG-20261004008）：`status = rejected` 表示本轮被额度挡下，随后的 `result` 以 `is_error` 结束。 */
  readonly rate_limit_info?: { readonly status?: string; readonly resetsAt?: number; readonly rateLimitType?: string }
  readonly event?: {
    readonly type?: string
    readonly delta?: { readonly type?: string; readonly text?: string; readonly thinking?: string }
    readonly content_block?: ClaudeContentBlock
  }
  readonly [key: string]: unknown
}

/** 用量归一（两端都用的统一形状）。 */
export type { TokenUsage }

/** 会话的装配入参（由适配器填写）。 */
export interface ClaudeSessionOptions {
  readonly executorId: ExecutorId
  readonly executionId: string
  readonly process: ManagedProcess
  /** 第一轮提示；空字符串表示「只起会话，不起轮次」（续接场景）。 */
  readonly prompt: string
  readonly resumeSessionId?: string
  /** 进程的工作目录：进审批摘要的 cwd（F018）；缺省时摘要报 `cwd_source: 'unknown'`。 */
  readonly workspace?: string
  /** 宿主工具（F005 T006）：本进程经 `--mcp-config` 声明了它们。 */
  readonly hostTools?: readonly HostToolSpec[]
  readonly onHostToolCall?: (call: AdapterHostToolCall) => Promise<HostToolVerdict>
  /**
   * 封闭形态（F005 T007）：宿主工具以外的 `can_use_tool` 一律 deny；init 帧里出现宿主工具以外的工具即越界；
   * 释放时（进程退出之后）删掉 CLI 按临时 cwd 建出的空项目目录。
   */
  readonly sealed?: { readonly projectDir: string }
  /** stop 之后多久轮次仍未结束就结束进程。 */
  readonly stopEscalationMs?: number
}
