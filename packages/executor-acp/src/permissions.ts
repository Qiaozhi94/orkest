/**
 * `session/request_permission` 的分派（F007 FR-004 / FR-008 / design §4）。
 *
 * 两条路：
 * - **宿主工具**（标题以档案给的前缀开头，如 `orkest_handoff`）：不进审批面。入参取同一 `toolCallId` 先到的
 *   `tool_call_update.rawInput`（请求里的 `rawInput` 为空，P5S；两者先后不固定，请求先到时最多等 2s），交给 Core 判定，通过回 `allow_once`、
 *   不通过回 `reject_once`（原因只落库：ACP 应答没有原因字段）。从未收到权限请求就到终态 = 放行旁路（`observed`）。
 * - **其它工具**：登记为待应答审批并发 `approval_request`（带选项，持久授权类置灰）；应答只可能回
 *   `allow_once` / `reject_once` 的 optionId，`scope` 一律忽略（裁决 #1）；找不到对应 kind 时回 `cancelled`
 *   并发 `error`，绝不退而选别的选项。
 *
 * 每个请求都保证最终应答：停止、释放、进程退出时统一以 `cancelled` 结算（ACP：取消时客户端须以 cancelled 应答）。
 *
 * 审批请求带归一化调用摘要 `subject`（F018 IR-001，{@link approvalSubjectOf}）；宿主工具在此之前已分流，从不带摘要出门。
 */

import { isAbsolute, resolve } from 'node:path'

import { ExecutorServiceError } from '@qiaozhi/orkest-contracts'
import type { ApprovalResponse, ApprovalSubject, ExecutorEventDraft, ExecutorState, HostToolVerdict } from '@qiaozhi/orkest-contracts'

import { approvalKindOf, approvalOptionsOf, optionFor } from './mapping.ts'
import type { ToolLedger } from './mapping.ts'
import type { AdapterHostToolCall } from './types.ts'

/** ACP 权限请求（只声明用到的字段）。 */
export interface PermissionParams {
  readonly toolCall?: { readonly toolCallId?: string; readonly title?: string | null; readonly kind?: string | null; readonly rawInput?: unknown; readonly locations?: unknown }
  readonly options?: readonly { readonly optionId?: string; readonly kind?: string; readonly name?: string }[]
  readonly [key: string]: unknown
}

/** ACP 权限应答。 */
export type PermissionOutcome = { readonly outcome: { readonly outcome: 'cancelled' } | { readonly outcome: 'selected'; readonly optionId: string } }

/** 宿主工具权限请求先于入参到达时，等入参的上限（真实报文里两者相差毫秒级）。 */
export const HOST_TOOL_INPUT_WAIT_MS = 2_000

/** 分派台的出口。 */
export interface PermissionPorts {
  readonly ledger: ToolLedger
  readonly persistentUnavailable: string
  readonly hostToolPrefix?: string
  readonly onHostToolCall?: (call: AdapterHostToolCall) => Promise<HostToolVerdict>
  /**
   * 会话目录（F041：拉起计划开了 `approvalSubjectFromToolCall` 才给）：审批摘要从首帧入参取命令 / 路径，cwd 按它推导
   * （{@link approvalSubjectOf} 的 `session` 参数）。
   */
  readonly subjectWorkspace?: string
  /** 等入参的上限（测试可调）；缺省 {@link HOST_TOOL_INPUT_WAIT_MS}。 */
  readonly hostToolInputWaitMs?: number
  emit(draft: ExecutorEventDraft): void
  status(state: ExecutorState): void
}

/**
 * 审批详情规整成界面已认的形状（F007-CODE-004）：`tool_name` / `display_name` 取工具首帧标题（如 `bash`），
 * `input` 取已缓存的入参，命令 / 路径缺失时用请求的标题（ACP 把命令原文放在 `toolCall.title`）或 `locations` 补齐——
 * 命令原文完整给出，不压成截断的 JSON；原请求原样留在 `toolCall` / `options` 里。
 */
export function approvalDetailOf(toolTitle: string | undefined, cachedInput: unknown, params: PermissionParams): Record<string, unknown> {
  const call = params.toolCall ?? {}
  const kind = call.kind ?? undefined
  const raw = typeof call.rawInput === 'object' && call.rawInput !== null ? call.rawInput as Record<string, unknown> : {}
  const cached = typeof cachedInput === 'object' && cachedInput !== null ? cachedInput as Record<string, unknown> : {}
  const input: Record<string, unknown> = { ...cached, ...raw }
  const requestTitle = typeof call.title === 'string' ? call.title : undefined
  const location = Array.isArray((call as { locations?: unknown }).locations) ? ((call as { locations: { path?: unknown }[] }).locations[0]?.path) : undefined
  if (kind === 'execute' && typeof input['command'] !== 'string' && requestTitle !== undefined) input['command'] = requestTitle
  if ((kind === 'edit' || kind === 'delete' || kind === 'move') && typeof input['file_path'] !== 'string') {
    const path = typeof location === 'string' ? location : requestTitle
    if (path !== undefined) input['file_path'] = path
  }
  const name = toolTitle ?? requestTitle ?? kind ?? 'tool'
  return { tool_name: name, display_name: name, input, toolCall: params.toolCall, options: params.options }
}

/**
 * 审批请求的归一化调用摘要（F018 IR-001 / design §4 表的 ACP 行）。字段取不到就不填，不猜：
 * - `tool`：同一 `toolCallId` 的 `tool_call` 首帧标题（请求里只有 `kind`，标题是命令文本 / 路径）；没收到首帧 → 不给摘要，
 *   消费方按「摘要缺失」处理（不按规则放行）。
 * - `command`：请求 `rawInput.command`；`paths`：`locations` 里的绝对路径。
 * - `cwd_source` 恒为 `unknown`、不填 `cwd`：请求不带调用的起始目录参数（`workdir` 一类在应答之后才出现），
 *   `tool_call` 首帧 `rawInput.cwd` 恒为会话目录、与实际起始目录可以不同，**不得**拿来当调用的 cwd（T007 探针 O6b / O6d）。
 *
 * 给了 `session`（F041 dsh 原生，T011 开发中补充）时按 dsh 的报文与语义推导：请求只有 `toolCallId`，入参取同一调用的首帧
 * （`session.input`）；命令取 `command`，路径另取 `file_path` / `path`（相对路径按 cwd 解析）；dsh bash 每条命令都在新 shell 里从
 * `workdir`（相对路径按会话目录解析）或会话目录起跑，所以给了 `workdir` 即 `reported`，没给即 cwd = 会话目录、`per_command`。
 */
export function approvalSubjectOf(toolName: string | undefined, params: PermissionParams, session?: { readonly workspace: string; readonly input: unknown }): ApprovalSubject | undefined {
  if (toolName === undefined || toolName.length === 0) return undefined
  const call = params.toolCall ?? {}
  const asRecord = (v: unknown): Record<string, unknown> | undefined => (typeof v === 'object' && v !== null && !Array.isArray(v) && Object.keys(v).length > 0 ? v as Record<string, unknown> : undefined)
  const raw = asRecord(call.rawInput) ?? (session === undefined ? undefined : asRecord(session.input)) ?? {}
  const command = typeof raw['command'] === 'string' ? raw['command'] : undefined
  const locations = Array.isArray(call.locations) ? call.locations as unknown[] : []
  const paths = [...new Set(locations.map(l => (typeof l === 'object' && l !== null ? (l as { path?: unknown }).path : undefined)).filter((p): p is string => typeof p === 'string' && isAbsolute(p)))]
  const callId = call.toolCallId
  const base = {
    tool: toolName,
    ...(typeof callId === 'string' && callId.length > 0 ? { call_id: callId } : {}),
    ...(command === undefined ? {} : { command }),
  }
  if (session === undefined) return { ...base, ...(paths.length > 0 ? { paths } : {}), cwd_source: 'unknown' }
  const workdir = typeof raw['workdir'] === 'string' && raw['workdir'].length > 0 ? raw['workdir'] : undefined
  const cwd = workdir === undefined ? session.workspace : resolve(session.workspace, workdir)
  const file = [raw['file_path'], raw['path']].find((p): p is string => typeof p === 'string' && p.length > 0)
  const all = paths.length > 0 || file === undefined ? paths : [resolve(cwd, file)]
  return { ...base, ...(all.length > 0 ? { paths: all } : {}), cwd, cwd_source: workdir === undefined ? 'per_command' : 'reported' }
}

const CANCELLED: PermissionOutcome = Object.freeze({ outcome: Object.freeze({ outcome: 'cancelled' as const }) })

interface PendingApproval {
  readonly options: PermissionParams['options']
  readonly resolve: (outcome: PermissionOutcome) => void
}

export class PermissionDesk {
  readonly #ports: PermissionPorts
  readonly #pending = new Map<string, PendingApproval>()
  /** 收到过权限回调的宿主工具调用（其余到终态的宿主工具调用走放行旁路）。 */
  readonly #callbacks = new Set<string>()
  /** 收到过 `request_permission` 的调用（F041 逐次审批的运行期闸据此判定）。 */
  readonly #asked = new Set<string>()
  #seq = 0
  /** 本轮被拒的审批数（F040 FR-009：2.x 拒绝即结束本轮的结算依据；每轮开头清零）。 */
  rejectsInTurn = 0

  constructor(ports: PermissionPorts) {
    this.#ports = ports
  }

  /** 是否有待用户应答的审批（在飞无进展计时在此期间暂停）。 */
  get waiting(): boolean {
    return this.#pending.size > 0
  }

  /** 宿主工具名（去掉前缀）；不是宿主工具返回 undefined。 */
  hostToolNameOf(title: string | undefined | null): string | undefined {
    const prefix = this.#ports.hostToolPrefix
    if (prefix === undefined || typeof title !== 'string' || !title.startsWith(prefix)) return undefined
    const name = title.slice(prefix.length)
    return name.length > 0 ? name : undefined
  }

  /** 该调用此前是否收到过 `request_permission`（F041 逐次审批的运行期闸）。 */
  asked(toolCallId: string): boolean {
    return this.#asked.has(toolCallId)
  }

  /** 反向请求入口（SDK 的 `requestPermission`）。 */
  async handle(params: PermissionParams): Promise<PermissionOutcome> {
    const toolCallId = params.toolCall?.toolCallId ?? ''
    this.#asked.add(toolCallId)
    const title = this.#ports.ledger.titleOf(toolCallId) ?? params.toolCall?.title ?? undefined
    const hostTool = this.hostToolNameOf(title)
    if (hostTool !== undefined) return this.#hostTool(toolCallId, hostTool, params)
    this.#seq += 1
    const requestId = `permission-${String(this.#seq)}`
    const workspace = this.#ports.subjectWorkspace
    const subject = approvalSubjectOf(this.#ports.ledger.toolNameOf(toolCallId), params, workspace === undefined ? undefined : { workspace, input: this.#ports.ledger.inputOf(toolCallId) })
    return new Promise<PermissionOutcome>(resolve => {
      this.#pending.set(requestId, { options: params.options, resolve })
      this.#ports.emit({
        kind: 'approval_request',
        requestId,
        approvalKind: approvalKindOf(params.toolCall?.kind ?? undefined),
        detail: approvalDetailOf(title, this.#ports.ledger.inputOf(toolCallId), params),
        options: approvalOptionsOf(params.options, this.#ports.persistentUnavailable),
        ...(subject === undefined ? {} : { subject }),
      })
      this.#ports.status('awaiting_approval')
    })
  }

  /**
   * 用户应答。
   * @throws ExecutorServiceError `not_deliverable` —— requestId 不是待应答的审批。
   */
  approve(response: ApprovalResponse): void {
    const pending = this.#pending.get(response.requestId)
    if (pending === undefined) throw new ExecutorServiceError({ code: 'not_deliverable', message: `没有待应答的审批请求：${response.requestId}` })
    this.#pending.delete(response.requestId)
    const optionId = optionFor(pending.options, response.decision)
    if (optionId === undefined) {
      pending.resolve(CANCELLED)
      this.#ports.emit({ kind: 'error', code: 'protocol', message: `审批请求 ${response.requestId} 没有 ${response.decision === 'allow' ? 'allow_once' : 'reject_once'} 选项：按取消应答，不退而选择其它选项（裁决 #1）` })
    } else {
      pending.resolve({ outcome: { outcome: 'selected', optionId } })
      if (response.decision === 'deny') this.rejectsInTurn += 1
    }
    // 还有别的审批待应答时维持 awaiting_approval：提前发 running 会让界面把另一张卡判成「已应答」（F007-CODE-002）。
    this.#ports.status(this.#pending.size > 0 ? 'awaiting_approval' : 'running')
  }

  /** 停止 / 释放 / 退出：全部待应答请求以 cancelled 结算。 */
  cancelAll(): void {
    for (const pending of this.#pending.values()) pending.resolve(CANCELLED)
    this.#pending.clear()
  }

  /**
   * 宿主工具调用到终态：没收到过权限回调且已完成 = 放行旁路，判定只落库（F005 DQ-003 同一规则）；
   * `failed` 表示调用没有发生，不是旁路。
   */
  observeTerminal(toolCallId: string, title: string | undefined, status: string | undefined): void {
    const toolName = this.hostToolNameOf(title)
    if (toolName === undefined || this.#callbacks.has(toolCallId) || status !== 'completed') return
    this.#callbacks.add(toolCallId)
    const args = this.#ports.ledger.inputOf(toolCallId) ?? {}
    void this.#ports.onHostToolCall?.({ toolName, args, via: 'observed' }).catch(() => undefined)
  }

  async #hostTool(toolCallId: string, toolName: string, params: PermissionParams): Promise<PermissionOutcome> {
    this.#callbacks.add(toolCallId)
    const args = await this.#ports.ledger.inputOrWait(toolCallId, this.#ports.hostToolInputWaitMs ?? HOST_TOOL_INPUT_WAIT_MS)
    let verdict: HostToolVerdict
    if (args === undefined) {
      verdict = { ok: false, text: '宿主未收到入参' }
      this.#ports.emit({ kind: 'raw', sourceType: 'orkest/host-tool-missing-input', payload: { toolCallId, toolName } })
    } else if (this.#ports.onHostToolCall === undefined) {
      verdict = { ok: false, text: '宿主未接收该工具' }
    } else {
      try {
        verdict = await this.#ports.onHostToolCall({ toolName, args, via: 'callback' })
      } catch {
        verdict = { ok: false, text: '宿主处理该工具时出错，本次调用未被记录' }
      }
    }
    const optionId = optionFor(params.options, verdict.ok ? 'allow' : 'deny')
    return optionId === undefined ? CANCELLED : { outcome: { outcome: 'selected', optionId } }
  }
}
