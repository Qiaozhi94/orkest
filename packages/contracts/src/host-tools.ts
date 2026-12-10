/**
 * 宿主工具契约（F005 IR-001 / design §4「宿主工具契约」、DQ-024）。
 *
 * 宿主工具 = Core 声明给外部 CLI、调用时由 Core 判定的工具（`handoff`、协调者的 `recommend`）。
 * 适配器只做「协议 ↔ 契约」翻译，不知道任何一个工具的语义。
 *
 * 三条形状约束：
 * - 工具在执行器服务上**登记一次**（{@link HostToolService.setHostTools}），此后该服务拉起的每个非封闭
 *   CLI 进程（start、takeover）都带上；**不**随执行请求携带（DOC-069 / 071）。
 * - 本次执行实际可用的宿主工具以事件报告（{@link hostToolsAvailabilityEvent}），**不**进受理回执——
 *   受理时 Claude 尚未握手，回执冻结为两个字段（DOC-070）。
 * - 回调不可序列化：v0.1 只有本机 runner，远程分发留给多机 Feature（design §7）。
 */

import type { ExecutorEventDraft, ExecutorEvent, ExecutorId } from './executor-events.ts'

/** 一个宿主工具的声明。`inputSchema` 是 JSON Schema，应带 `additionalProperties: false`。 */
export interface HostToolSpec {
  readonly name: string
  readonly description: string
  readonly inputSchema: Readonly<Record<string, unknown>>
}

/**
 * 模型对宿主工具的一次调用。
 *
 * `executionId` 由 executor-shared 按会话盖上「当前轮次」的执行 id；不是 Core 发起的轮次
 * （经 dsh Chat 直接对话、接管轮）盖章为空——Core 不受理这类调用（DOC-084）。
 * `via = 'observed'`：CLI 自行放行、调用已发生，判定只落库、不回模型（Claude 放行旁路）。
 */
export interface HostToolCall {
  readonly executionId?: string
  readonly toolName: string
  /** 该会话内第几次宿主工具调用（从 1 起），同一执行按它串行判定、以最后一次为准。 */
  readonly callSeq: number
  readonly args: unknown
  readonly via: 'callback' | 'observed'
  /** F040 FR-011：调用来自回答末尾的文本交接块（OpenCode 2.x）；缺省 = 工具调用。`via` 恒为 `observed`。 */
  readonly source?: 'text_block'
}

/** 判定：`text` 原样回给模型（`observed` 时不回）。 */
export type HostToolVerdict = { readonly ok: true; readonly text: string } | { readonly ok: false; readonly text: string }

/** 服务级登记：工具清单 + 调用出口。 */
export interface HostToolRegistration {
  readonly specs: readonly HostToolSpec[]
  readonly onCall: (call: HostToolCall) => Promise<HostToolVerdict>
}

/**
 * 可用性不含某个工具时，执行器能报告的原因（`session_predates` 是 Core 继承时的判断，不在此列）。
 * `stub_unavailable`（F007 IR-005）：执行器挂载宿主工具桩之前的预检失败，本次执行没有挂上桩。
 */
export type HostToolsUnavailableReason = 'cli_rejected' | 'stub_unavailable'

/** {@link HostToolsUnavailableReason} 的全集（解析可用性事件时按它校验）。 */
export const HOST_TOOLS_UNAVAILABLE_REASONS = ['cli_rejected', 'stub_unavailable'] as const satisfies readonly HostToolsUnavailableReason[]

/**
 * F040 FR-011：宿主工具经什么通道到达。`tool` = 工具调用（MCP / 动态工具，缺省）；`text_block` = 成员在回答末尾写交接块
 * （OpenCode 2.x：MCP 只能经已关闭的 Code Mode 到达）。
 */
export type HostToolChannel = 'tool' | 'text_block'

/** 本次执行 / 该会话当前进程实际可用的宿主工具（名称不带 `mcp__orkest__` 前缀）。 */
export interface HostToolsAvailability {
  readonly available: readonly string[]
  readonly reason?: HostToolsUnavailableReason
  /** 缺省 = `tool`。 */
  readonly channel?: HostToolChannel
}

/** 可用性事件的 `raw.sourceType`。 */
export const HOST_TOOLS_SOURCE_TYPE = 'orkest/host-tools'

/** 构造可用性事件（payload 为冻结副本，调用方之后改数组不影响已发出的事件）。 */
export function hostToolsAvailabilityEvent(availability: HostToolsAvailability): ExecutorEventDraft & { kind: 'raw' } {
  const payload: HostToolsAvailability = Object.freeze({
    available: Object.freeze([...availability.available]),
    ...(availability.reason === undefined ? {} : { reason: availability.reason }),
    ...(availability.channel === undefined ? {} : { channel: availability.channel }),
  })
  return { kind: 'raw', sourceType: HOST_TOOLS_SOURCE_TYPE, payload }
}

/** 从事件里读可用性；不是可用性事件、或 payload 形状不在封闭集合内 → `undefined`（不猜）。 */
export function hostToolsAvailabilityOf(event: ExecutorEvent): HostToolsAvailability | undefined {
  if (event.kind !== 'raw' || event.sourceType !== HOST_TOOLS_SOURCE_TYPE) return undefined
  const payload = event.payload
  if (typeof payload !== 'object' || payload === null) return undefined
  const keys = Object.keys(payload)
  if (!keys.every(k => k === 'available' || k === 'reason' || k === 'channel')) return undefined
  const { available, reason, channel } = payload as { available?: unknown; reason?: unknown; channel?: unknown }
  if (!Array.isArray(available) || !available.every(n => typeof n === 'string')) return undefined
  if (reason !== undefined && !(HOST_TOOLS_UNAVAILABLE_REASONS as readonly unknown[]).includes(reason)) return undefined
  if (channel !== undefined && channel !== 'tool' && channel !== 'text_block') return undefined
  return {
    available: [...available as string[]],
    ...(reason === undefined ? {} : { reason: reason as HostToolsUnavailableReason }),
    ...(channel === undefined ? {} : { channel: channel as HostToolChannel }),
  }
}

/** Claude 侧 MCP 工具名 → 宿主工具名：只认 `mcp__orkest__<name>`，其它 MCP 工具不是宿主工具。 */
export const HOST_TOOL_MCP_PREFIX = 'mcp__orkest__'

export function hostToolNameOf(rawToolName: string): string | undefined {
  if (!rawToolName.startsWith(HOST_TOOL_MCP_PREFIX)) return undefined
  const name = rawToolName.slice(HOST_TOOL_MCP_PREFIX.length)
  return name === '' ? undefined : name
}

/** 一次性封闭执行（协调者的 CLI 载体）：除 `hostTools` 外无任何工具，挡读也挡写（design DQ-004 / DQ-013 / DQ-014）。 */
export interface SealedRunRequest {
  readonly executorId: ExecutorId
  readonly configId?: string
  readonly model?: string
  readonly effort?: string
  readonly prompt: string
  readonly hostTools: readonly HostToolSpec[]
  readonly onHostToolCall: (call: HostToolCall) => Promise<HostToolVerdict>
  readonly timeoutMs: number
}

/**
 * 封闭形态在运行期被越界（如 Codex 出现白名单外 item、Claude 的 init 帧里出现宿主工具以外的工具）时，
 * 适配器中断本轮并发一条 `error` 事件，`code` 取它。封闭**建立或核验**失败则由 `openSealed` 直接抛错。
 * 两者都判 `sealed_failed`，不降级执行。
 */
export const SEALED_VIOLATION_CODE = 'orkest/sealed-violation'

/** 封闭执行的结束方式。封闭建立或核验失败 → `sealed_failed`，**不降级为未封闭执行**。 */
export interface SealedRunOutcome {
  readonly ended: 'completed' | 'timeout' | 'sealed_failed' | 'interrupted'
  /** 执行器侧的一次性会话 id（只作审计，不登记所有权）。 */
  readonly cliSessionRef?: string
  readonly reason?: string
}

/** 执行器服务上的宿主工具入口（`ExecutorService` 继承它；F005 T030 / T031）。 */
export interface HostToolService {
  /** 服务级登记；`null` 清除。此后拉起的非封闭进程（start / takeover）都带上这组工具。 */
  setHostTools(registration: HostToolRegistration | null): void
  /**
   * 该会话**当前进程**的宿主工具：以登记的工具拉起时，拉起即返回声明值，收到可用性报告后换成确认值；
   * Codex 经 `thread/resume` 拉起（声明不了工具）或进程不在本服务手里 → `undefined`（Round 12 B-1）。
   */
  hostToolsOf(sessionId: string): HostToolsAvailability | undefined
  /** 一次性封闭执行；不经 start / continue、不建 dsh 会话、不登记所有权。Promise 结束即结束信号。 */
  runSealed(request: SealedRunRequest): Promise<SealedRunOutcome>
}
