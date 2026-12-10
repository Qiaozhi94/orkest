/**
 * 反向交互请求的分派（F008 FR-005 / FR-006 / FR-008 / design §4 反向请求处理表）。
 *
 * `interaction/requestPermission` 两条路：
 * - **宿主工具**（工具名以 `mcp__orkest__` 开头，如 `mcp__orkest__handoff`）：不进用户审批面。参数取同一请求的 `input`，
 *   交给共享层判定；通过回「允许一次」选项的 `response` 原样，不通过回拒绝选项的 `response`、但把其中 `reason` 换成判定文本
 *   （FR-005「原样回传」的唯一例外：门前探针 Q3 证实模型同轮收得到）。从不选「总是允许」。
 * - **其它工具**：登记为待应答审批并发 `approval_request`（带 `riskLevel`、选项、`subject`）。用户选「允许一次 / 拒绝」后回传
 *   **该选项自带的 `response` 对象**——回 `optionId` 协议层不报错、工具却被拒（形状陷阱，R-001 §6.2）。持久授权类选项置灰、
 *   从不回传（F007 裁决 #1）。找不到对应选项时回拒绝并发 `error`，绝不退而选别的选项。
 *
 * 同一 `requestId` 的重发由传输层去重（只到这里一次）。`permission.resolved` 用来核对：用户放行而事件为 `deny`
 * 即形状被拒——立即报错，该轮自然结束后以 `protocol` 结算（适配器自身缺陷必须显式失败）。
 */

import { isAbsolute } from 'node:path'

import { ExecutorServiceError } from '@qiaozhi/orkest-contracts'
import type { ApprovalOption, ApprovalResponse, ApprovalSubject, ExecutorEventDraft, HostToolVerdict, InputAnswer, InputQuestion } from '@qiaozhi/orkest-contracts'

import { approvalKindOf } from './mapper.ts'
import type { ReverseReply } from './transport.ts'
import type { AdapterHostToolCall } from './types.ts'

/** 宿主工具在 zcode 里的工具名前缀（MCP server `orkest` → `mcp__orkest__<工具>`，门前探针 Q10）。 */
export const HOST_TOOL_PREFIX = 'mcp__orkest__'

/** zcode 权限选项（只声明用到的字段）。 */
export interface ZcodePermissionOption {
  readonly optionId?: string
  readonly kind?: string
  readonly name?: string
  readonly description?: string
  readonly response?: Record<string, unknown>
}

/** `interaction/requestPermission` 的参数。 */
export interface PermissionParams {
  readonly requestId?: string
  readonly toolCallId?: string
  readonly toolName?: string
  readonly input?: unknown
  readonly reason?: string
  readonly riskLevel?: string
  readonly options?: readonly ZcodePermissionOption[]
  readonly origin?: { readonly kind?: string; readonly agentId?: string; readonly description?: string; readonly parentToolCallId?: string }
  readonly [key: string]: unknown
}

/** 只有这两种选项可点；其余（`allow_always`、会话级放行等）一律置灰。 */
export const ANSWERABLE_OPTION_KINDS: readonly string[] = ['allow_once', 'deny']

export interface InteractionPorts {
  readonly persistentUnavailable: string
  readonly onHostToolCall?: (call: AdapterHostToolCall) => Promise<HostToolVerdict>
  emit(draft: ExecutorEventDraft): void
  /** 本轮判失败但不立即报错（F008-CODE-003）：轮末由会话发唯一一条 `error`，轮中途发 error 会让 Core 提前结算。 */
  failTurn(reason: string): void
  /** 待应答集合变化（会话据此发状态事件、暂停 / 恢复空闲计时）。 */
  changed(): void
}

interface PendingApproval {
  readonly params: PermissionParams
  readonly resolve: (reply: ReverseReply) => void
}

/** `interaction/requestUserInput` 的参数（门前探针 Q1 / Q15）。 */
export interface UserInputParams {
  readonly requestId?: string
  readonly toolCallId?: string
  readonly prompt?: string
  readonly questions?: readonly { readonly question?: string; readonly header?: string; readonly multiSelect?: boolean; readonly options?: readonly { readonly label?: string; readonly value?: string; readonly description?: string }[] }[]
  readonly origin?: PermissionParams['origin']
  readonly [key: string]: unknown
}

interface PendingInput {
  readonly questions: readonly InputQuestion[]
  readonly resolve: (reply: ReverseReply) => void
}

/** zcode 的题目 → 契约题目：`id` 取问题原文（运行时按原文取答案），选项 `id` 取 `value`。 */
export function inputQuestionsOf(params: UserInputParams): InputQuestion[] {
  return (params.questions ?? []).map(q => ({
    id: String(q.question ?? ''),
    ...(typeof q.header === 'string' && q.header.length > 0 ? { header: q.header } : {}),
    question: String(q.question ?? ''),
    multiSelect: q.multiSelect === true,
    options: (q.options ?? []).map(o => ({ id: String(o.value ?? o.label ?? ''), label: String(o.label ?? o.value ?? ''), ...(typeof o.description === 'string' ? { description: o.description } : {}) })),
  }))
}

/** 同一请求里原文相同的题（运行时按原文取答案，重复即无法区分，F008 IR-003 / DOC-026）。 */
export function duplicateQuestionsOf(questions: readonly InputQuestion[]): string[] {
  const seen = new Set<string>()
  const dup = new Set<string>()
  for (const q of questions) (seen.has(q.question) ? dup : seen).add(q.question)
  return [...dup]
}

/**
 * 作答体（门前探针 Q15）：`accept` → `{action:"accept", content:{answers:{"<问题原文>": 值 | 值数组}}}`；`decline` → `{action:"decline"}`。
 * @throws ExecutorServiceError `not_deliverable` —— accept 时有题没答。
 */
export function inputReplyOf(questions: readonly InputQuestion[], answer: InputAnswer): Record<string, unknown> {
  if (answer.action === 'decline') return { action: 'decline' }
  const answers: Record<string, string | readonly string[]> = {}
  for (const q of questions) {
    const value = answer.answers?.[q.id]
    const empty = value === undefined || (typeof value === 'string' ? value.trim().length === 0 : value.length === 0)
    if (empty) throw new ExecutorServiceError({ code: 'not_deliverable', message: `提问「${q.question}」还没有答案：全部作答后才能提交，或选择跳过这次提问` })
    answers[q.question] = value
  }
  return { action: 'accept', content: { answers } }
}

/** 宿主工具名（去掉前缀）；不是宿主工具返回 undefined。 */
export function hostToolNameOf(toolName: unknown): string | undefined {
  if (typeof toolName !== 'string' || !toolName.startsWith(HOST_TOOL_PREFIX)) return undefined
  const name = toolName.slice(HOST_TOOL_PREFIX.length)
  return name.length > 0 ? name : undefined
}

/** zcode 选项 → 契约选项；只有「允许一次 / 拒绝」可点。 */
export function approvalOptionsOf(options: readonly ZcodePermissionOption[] | undefined, persistentUnavailable: string): ApprovalOption[] {
  return (options ?? []).map(option => ({
    id: String(option.optionId ?? option.kind ?? ''),
    kind: String(option.kind ?? ''),
    label: String(option.name ?? option.kind ?? ''),
    ...(ANSWERABLE_OPTION_KINDS.includes(String(option.kind)) ? {} : { unavailable: persistentUnavailable }),
  }))
}

/** 按决定选应答：`allow` 只取 `allow_once`、`deny` 只取 `deny` 的 `response`；找不到返回 undefined。 */
export function responseFor(options: readonly ZcodePermissionOption[] | undefined, decision: 'allow' | 'deny'): Record<string, unknown> | undefined {
  const kind = decision === 'allow' ? 'allow_once' : 'deny'
  const hit = (options ?? []).find(option => option.kind === kind && typeof option.response === 'object' && option.response !== null)
  return hit?.response
}

/** 归一化调用摘要（F018 IR-001 / F008 FR-005）：`cwd` 不填、`cwd_source` 恒为 `unknown`（Bash 工作目录跨调用保持）。 */
export function approvalSubjectOf(params: PermissionParams): ApprovalSubject | undefined {
  const tool = params.toolName
  if (typeof tool !== 'string' || tool.length === 0) return undefined
  const input = typeof params.input === 'object' && params.input !== null ? params.input as Record<string, unknown> : {}
  const command = typeof input['command'] === 'string' ? input['command'] : undefined
  const candidates = [input['file_path'], input['path'], input['notebook_path'], ...(Array.isArray(input['paths']) ? input['paths'] : [])]
  const paths = [...new Set(candidates.filter((p): p is string => typeof p === 'string' && isAbsolute(p)))]
  const callId = params.toolCallId
  return {
    tool,
    ...(typeof callId === 'string' && callId.length > 0 ? { call_id: callId } : {}),
    ...(command === undefined ? {} : { command }),
    ...(paths.length > 0 ? { paths } : {}),
    cwd_source: 'unknown',
  }
}

/** 审批详情（界面已认的形状 + zcode 的 `riskLevel` 与子 agent 来源）。 */
export function approvalDetailOf(params: PermissionParams): Record<string, unknown> {
  const name = typeof params.toolName === 'string' ? params.toolName : 'tool'
  const subagent = params.origin?.kind === 'subagent' ? (params.origin.description ?? params.origin.agentId ?? '') : undefined
  return {
    tool_name: name,
    display_name: name,
    input: params.input ?? {},
    ...(typeof params.riskLevel === 'string' ? { riskLevel: params.riskLevel } : {}),
    ...(typeof params.reason === 'string' ? { reason: params.reason } : {}),
    ...(subagent === undefined ? {} : { subagent }),
    ...(params.origin === undefined ? {} : { origin: params.origin }),
  }
}

export class InteractionDesk {
  readonly #ports: InteractionPorts
  readonly #approvals = new Map<string, PendingApproval>()
  /** 已应答的审批：requestId → 用户的决定（`permission.resolved` 核对用）。 */
  readonly #answered = new Map<string, 'allow' | 'deny'>()
  readonly #inputs = new Map<string, PendingInput>()

  constructor(ports: InteractionPorts) {
    this.#ports = ports
  }

  /** 待审批数。 */
  get approvals(): number {
    return this.#approvals.size
  }

  /** 待作答提问数。 */
  get inputs(): number {
    return this.#inputs.size
  }

  /** 是否有任何待应答请求（待审批或待作答；空闲计时在此期间暂停，与状态事件同源）。 */
  get waiting(): boolean {
    return this.#approvals.size > 0 || this.#inputs.size > 0
  }

  /**
   * `interaction/requestUserInput` 入口（FR-006）：登记待作答并发可应答的 `input_request`（多题）。
   * 原文重复的题无法区分答案：转交只读提问、立即回 `decline` 并记诊断，该轮继续（不猜、不合并答案）。
   */
  async userInput(raw: Record<string, unknown>): Promise<ReverseReply> {
    const params = raw as UserInputParams
    const requestId = typeof params.requestId === 'string' && params.requestId.length > 0 ? params.requestId : undefined
    const questions = inputQuestionsOf(params)
    const prompt = questions.map(q => q.question).join('\n') || String(params.prompt ?? '')
    const origin = params.origin?.kind === 'subagent' ? `子 agent：${params.origin.description ?? params.origin.agentId ?? ''}` : undefined
    const duplicates = duplicateQuestionsOf(questions)
    if (requestId === undefined || duplicates.length > 0 || questions.length === 0) {
      const why = requestId === undefined ? '提问缺 requestId，Orkest 无法登记' : questions.length === 0 ? 'zcode 发来的提问没有题目' : 'zcode 发来原文相同的两道题，Orkest 无法区分答案'
      this.#ports.emit({ kind: 'input_request', requestId: requestId ?? 'unregistered', prompt: `${prompt}\n（${why}，已跳过并告知成员）`, ...(questions.length === 0 ? {} : { questions }), ...(origin === undefined ? {} : { origin }), answerable: false })
      this.#ports.emit({ kind: 'raw', sourceType: 'orkest/zcode-input-declined', payload: { requestId: requestId ?? null, reason: why, duplicates } })
      return { result: { action: 'decline' } }
    }
    return new Promise<ReverseReply>(resolve => {
      this.#inputs.set(requestId, { questions, resolve })
      this.#ports.emit({ kind: 'input_request', requestId, prompt, questions, ...(origin === undefined ? {} : { origin }) })
      this.#ports.changed()
    })
  }

  /**
   * 用户作答 / 跳过。
   * @throws ExecutorServiceError `not_deliverable` —— requestId 不是待作答的提问，或 accept 时有题没答。
   */
  answerInput(answer: InputAnswer): void {
    const pending = this.#inputs.get(answer.requestId)
    if (pending === undefined) throw new ExecutorServiceError({ code: 'not_deliverable', message: `没有待作答的提问：${answer.requestId}` })
    const reply = inputReplyOf(pending.questions, answer)
    this.#inputs.delete(answer.requestId)
    pending.resolve({ result: reply })
    this.#ports.changed()
  }

  /** `interaction/requestPermission` 入口。 */
  async permission(raw: Record<string, unknown>): Promise<ReverseReply> {
    const params = raw as PermissionParams
    const hostTool = hostToolNameOf(params.toolName)
    if (hostTool !== undefined) return this.#hostTool(hostTool, params)
    const requestId = typeof params.requestId === 'string' && params.requestId.length > 0 ? params.requestId : undefined
    if (requestId === undefined) return { result: denyResponse(params.options, '审批请求缺 requestId，Orkest 无法登记，按拒绝应答') }
    const subject = approvalSubjectOf(params)
    return new Promise<ReverseReply>(resolve => {
      this.#approvals.set(requestId, { params, resolve })
      this.#ports.emit({
        kind: 'approval_request',
        requestId,
        approvalKind: approvalKindOf(params.toolName),
        detail: approvalDetailOf(params),
        options: approvalOptionsOf(params.options, this.#ports.persistentUnavailable),
        ...(subject === undefined ? {} : { subject }),
      })
      this.#ports.changed()
    })
  }

  /**
   * 用户应答审批。
   * @throws ExecutorServiceError `not_deliverable` —— requestId 不是待应答的审批。
   */
  approve(response: ApprovalResponse): void {
    const pending = this.#approvals.get(response.requestId)
    if (pending === undefined) throw new ExecutorServiceError({ code: 'not_deliverable', message: `没有待应答的审批请求：${response.requestId}` })
    this.#approvals.delete(response.requestId)
    const chosen = responseFor(pending.params.options, response.decision)
    if (chosen === undefined) {
      pending.resolve({ result: denyResponse(pending.params.options, 'Orkest 找不到对应的审批选项，按拒绝应答') })
      this.#answered.set(response.requestId, 'deny')
      this.#ports.failTurn(`审批请求 ${response.requestId} 没有 ${response.decision === 'allow' ? 'allow_once' : 'deny'} 选项：按拒绝应答，不退而选择其它选项（裁决 #1）`)
    } else {
      pending.resolve({ result: chosen })
      this.#answered.set(response.requestId, response.decision)
    }
    this.#ports.changed()
  }

  /**
   * `permission.resolved` 核对：用户放行而事件为 `deny` → 形状被拒。
   * @returns 失败原因；核对通过返回 undefined。
   */
  verifyResolved(payload: Record<string, unknown>): string | undefined {
    const requestId = typeof payload['requestId'] === 'string' ? payload['requestId'] : undefined
    if (requestId === undefined) return undefined
    const decided = this.#answered.get(requestId)
    this.#answered.delete(requestId)
    if (decided !== 'allow' || payload['decision'] !== 'deny') return undefined
    return `审批应答形状被拒：用户选择了允许，zcode 却按拒绝结算（请求 ${requestId}）。适配器回传的应答不被运行时接受，本轮结束后按协议错误结算`
  }

  /** 释放 / 退出：待应答请求一律按拒绝结算（运行时关 stdin 时也会这样判，design §5「关闭与卸载」）。 */
  cancelAll(reason: string): void {
    for (const pending of this.#approvals.values()) pending.resolve({ result: denyResponse(pending.params.options, reason) })
    this.#approvals.clear()
    for (const pending of this.#inputs.values()) pending.resolve({ result: { action: 'decline' } })
    this.#inputs.clear()
  }

  async #hostTool(toolName: string, params: PermissionParams): Promise<ReverseReply> {
    let verdict: HostToolVerdict
    if (this.#ports.onHostToolCall === undefined) {
      verdict = { ok: false, text: '宿主未接收该工具' }
    } else {
      try {
        verdict = await this.#ports.onHostToolCall({ toolName, args: params.input ?? {}, via: 'callback' })
      } catch {
        verdict = { ok: false, text: '宿主处理该工具时出错，本次调用未被记录' }
      }
    }
    if (verdict.ok) {
      const allow = responseFor(params.options, 'allow')
      if (allow !== undefined) return { result: allow }
      this.#ports.emit({ kind: 'raw', sourceType: 'orkest/host-tool-no-allow-option', payload: { toolName } })
      return { result: denyResponse(params.options, '宿主工具请求没有「允许一次」选项，Orkest 不选其它选项') }
    }
    return { result: denyResponse(params.options, verdict.text) }
  }
}

/** 拒绝应答：取拒绝选项的 `response`、把 `reason` 换成给定文本；没有拒绝选项时按同形构造。 */
export function denyResponse(options: readonly ZcodePermissionOption[] | undefined, reason: string): Record<string, unknown> {
  const base = responseFor(options, 'deny') ?? { decision: 'deny' }
  return { ...base, reason }
}
