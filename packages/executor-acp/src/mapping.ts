/**
 * ACP → `ExecutorEvent` 映射（F007 FR-005 / FR-006 / design §4「Event / Trace Contract」）。
 *
 * 相对 F002 静态映射表的三处修正（门前探针）：轮次用量只取 `session/prompt` 回执的三个字段；
 * `usage_update`（上下文占用与会话累计费用）只进 `raw`；`agent/error` 映射为 `error`。
 * 取消口径：停止时尚未到终态的工具一律以 `status: 'cancelled'` 结算，CLI 事后报的终态只进 `raw`。
 */

import type { ApprovalKind, ApprovalOption, ExecutorEventDraft, TokenUsage, ToolResultStatus } from '@qiaozhi/orkest-contracts'

import type { AcpToolCallFacts } from './types.ts'

/** `session/update` 的载荷（只声明用到的字段，其余原样进 raw）。 */
export interface AcpUpdate {
  readonly sessionUpdate?: string
  readonly content?: unknown
  readonly toolCallId?: string
  readonly title?: string
  readonly kind?: string
  readonly status?: string
  readonly rawInput?: unknown
  readonly rawOutput?: unknown
  readonly configOptions?: unknown
  readonly currentModeId?: string
  readonly [key: string]: unknown
}

/** ACP 工具种类 → 统一审批种类。 */
export function approvalKindOf(toolKind: string | undefined): ApprovalKind {
  switch (toolKind) {
    case 'execute':
      return 'command_execution'
    case 'edit':
    case 'delete':
    case 'move':
      return 'file_write'
    case 'fetch':
      return 'network'
    default:
      return 'other'
  }
}

/** 文本块（`{type:'text', text}`）取文本；其它内容块不是可见文本。 */
export function textOf(content: unknown): string | undefined {
  if (typeof content !== 'object' || content === null) return undefined
  const block = content as { type?: unknown; text?: unknown }
  return block.type === 'text' && typeof block.text === 'string' ? block.text : undefined
}

/** 持久授权类选项的种类（裁决 #1：置灰、从不回传）。 */
export const PERSISTENT_OPTION_KINDS: readonly string[] = ['allow_always', 'reject_always']

/** ACP 权限选项 → 契约选项；持久授权类带置灰原因。 */
export function approvalOptionsOf(options: readonly { optionId?: string; kind?: string; name?: string }[] | undefined, persistentUnavailable: string): ApprovalOption[] {
  return (options ?? []).map(option => ({
    id: String(option.optionId ?? ''),
    kind: String(option.kind ?? ''),
    label: String(option.name ?? option.kind ?? ''),
    ...(PERSISTENT_OPTION_KINDS.includes(String(option.kind)) ? { unavailable: persistentUnavailable } : {}),
  }))
}

/** 应答选项：`allow` 只选 `allow_once`、`deny` 只选 `reject_once`；找不到返回 undefined（绝不退而选别的）。 */
export function optionFor(options: readonly { optionId?: string; kind?: string }[] | undefined, decision: 'allow' | 'deny'): string | undefined {
  const kind = decision === 'allow' ? 'allow_once' : 'reject_once'
  const hit = (options ?? []).find(option => option.kind === kind && typeof option.optionId === 'string')
  return hit?.optionId
}

/** `session/prompt` 回执的用量：轮次用量只取三个字段，其余（缓存读、思考）另行进 raw。 */
export function turnUsageOf(usage: unknown): TokenUsage | undefined {
  if (typeof usage !== 'object' || usage === null) return undefined
  const u = usage as { inputTokens?: unknown; outputTokens?: unknown; totalTokens?: unknown }
  const pick = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? value : undefined)
  const out: TokenUsage = {}
  const input = pick(u.inputTokens)
  const output = pick(u.outputTokens)
  const total = pick(u.totalTokens)
  if (input !== undefined) out.inputTokens = input
  if (output !== undefined) out.outputTokens = output
  if (total !== undefined) out.totalTokens = total
  return Object.keys(out).length > 0 ? out : undefined
}

/** select 的取值：分组（`SessionConfigSelectGroup`，`{ group, options: [...] }`）展平，顺序照广告。 */
function selectValuesOf(options: unknown): string[] {
  if (!Array.isArray(options)) return []
  return options.flatMap((o: unknown): string[] => {
    if (typeof o !== 'object' || o === null) return []
    const item = o as { value?: unknown; options?: unknown }
    return Array.isArray(item.options) ? selectValuesOf(item.options) : [String(item.value ?? '')]
  })
}

/** 会话配置项里某一类（`mode` / `model` / `thought_level`）的当前值与 id。 */
export function configOptionOf(configOptions: unknown, category: string): { readonly id: string; readonly currentValue: string | undefined; readonly values: readonly string[] } | undefined {
  if (!Array.isArray(configOptions)) return undefined
  for (const option of configOptions as { id?: unknown; category?: unknown; currentValue?: unknown; options?: unknown }[]) {
    if (option.category !== category || typeof option.id !== 'string') continue
    const values = selectValuesOf(option.options).filter(v => v.length > 0)
    return { id: option.id, currentValue: typeof option.currentValue === 'string' ? option.currentValue : undefined, values }
  }
  return undefined
}

const ACP_FILE_KIND_VERB: Readonly<Record<string, string>> = {
  read: 'Read',
  edit: 'Edit',
  write: 'Write',
  delete: 'Delete',
}

/** BUG-20261215006：ACP 把读写编辑都标成泛化标题 `File <path>` 时，保留 `update.kind` 的动作语义。 */
function acpToolUseName(title: string | undefined, kind: string | undefined): string {
  if (title !== undefined && kind !== undefined) {
    const fileMatch = /^File\s+(.+)$/u.exec(title.trim())
    const verb = ACP_FILE_KIND_VERB[kind.toLowerCase()]
    if (fileMatch?.[1] !== undefined && verb !== undefined) return `${verb} ${fileMatch[1]}`
  }
  return title ?? kind ?? 'tool'
}

interface ToolEntry {
  title: string | undefined
  kind: string | undefined
  terminal: boolean
  input: unknown
  /** 标题取自 `tool_call` 首帧（= 工具名）；只由 `tool_call_update` 补上的标题是命令文本或路径，不算工具名。 */
  named: boolean
  /** 已发出 `tool_use`（`tool_input` 只补给已声明的调用）。 */
  declared: boolean
  /** `tool_use` 带出的入参（JSON 文本）：补充与它相同即不发。 */
  declaredInput: string | undefined
  /** 已发过 `tool_input`（每个 callId 至多一次）。 */
  supplemented: boolean
  /** `tool_call` 首帧的标题 / 种类 / `locations`（F047 T018：禁用工具与逐次审批闸只看首帧）；没收到首帧 = undefined。 */
  first: AcpToolCallFacts | undefined
}

/**
 * 一个会话里的工具账本：`tool_call` 登记、`tool_call_update` 合并标题与入参、终态只结算一次；
 * 停止时把未到终态的工具记下，轮次结算时统一出 `cancelled`（FR-006）。
 */
export class ToolLedger {
  readonly #tools = new Map<string, ToolEntry>()
  readonly #cancelled = new Set<string>()
  readonly #inputWaiters = new Map<string, ((input: unknown) => void)[]>()

  /** `tool_call`：登记并给出 `tool_use`。 */
  call(update: AcpUpdate): ExecutorEventDraft {
    const id = update.toolCallId ?? ''
    const input = update.rawInput ?? {}
    const supplemented = this.#tools.get(id)?.supplemented ?? false
    this.#tools.set(id, {
      title: update.title,
      kind: update.kind,
      terminal: isTerminal(update.status),
      input: update.rawInput === undefined || isEmptyObject(update.rawInput) ? undefined : update.rawInput,
      named: update.title !== undefined,
      declared: true,
      declaredInput: jsonOf(input),
      supplemented,
      first: this.#tools.get(id)?.first ?? factsOf(update),
    })
    return { kind: 'tool_use', callId: id, name: acpToolUseName(update.title, update.kind), input }
  }

  /**
   * `tool_call_update`：终态给出 `tool_result{status}`（ACP 原状态照搬）；已按取消结算的工具的终态只进 raw；非终态进 raw。
   *
   * 入参晚到（F018 IR-005）：首帧 `tool_call` 的入参可能是 `{}` 或只有会话目录，完整入参在后续更新里。某个已声明的调用
   * **首次**带来与 `tool_use` 不同的非空入参时，先给一条 `tool_input`（每个 callId 至多一次，只追加、不改写已发的声明）。
   */
  update(update: AcpUpdate): ExecutorEventDraft[] {
    const id = update.toolCallId ?? ''
    const entry = this.#tools.get(id) ?? { title: undefined, kind: undefined, terminal: false, input: undefined, named: false, declared: false, declaredInput: undefined, supplemented: false, first: undefined }
    if (entry.title === undefined && update.title !== undefined) entry.title = update.title
    if (update.kind !== undefined) entry.kind ??= update.kind
    const drafts: ExecutorEventDraft[] = []
    if (update.rawInput !== undefined && !isEmptyObject(update.rawInput)) {
      entry.input = update.rawInput
      for (const resolve of this.#inputWaiters.get(id) ?? []) resolve(update.rawInput)
      this.#inputWaiters.delete(id)
      if (entry.declared && !entry.supplemented && jsonOf(update.rawInput) !== entry.declaredInput) {
        entry.supplemented = true
        drafts.push({ kind: 'tool_input', callId: id, input: update.rawInput })
      }
    }
    this.#tools.set(id, entry)
    const status = update.status
    if (!isTerminal(status) || entry.terminal || this.#cancelled.has(id)) {
      drafts.push({ kind: 'raw', sourceType: 'tool_call_update', payload: update })
      return drafts
    }
    entry.terminal = true
    drafts.push({ kind: 'tool_result', callId: id, output: update.rawOutput ?? update.content ?? { status }, status: status as ToolResultStatus })
    return drafts
  }

  /** 工具的首个标题（`tool_call` 帧的标题是工具名；后续更新会把标题改成命令文本）。 */
  titleOf(toolCallId: string): string | undefined {
    return this.#tools.get(toolCallId)?.title
  }

  /** 工具名：只取 `tool_call` 首帧的标题；没收到首帧（只见过更新）返回 undefined，不拿命令文本冒充。 */
  toolNameOf(toolCallId: string): string | undefined {
    const entry = this.#tools.get(toolCallId)
    return entry?.named === true ? entry.title : undefined
  }

  /** `tool_call` 首帧的事实（标题、种类、`locations`）；没收到首帧返回 `{}`，不拿后续更新冒充。 */
  firstFactsOf(toolCallId: string): AcpToolCallFacts {
    return this.#tools.get(toolCallId)?.first ?? {}
  }

  /** 已缓存的入参（宿主工具：入参先于权限请求随 `tool_call_update` 到达，P5S）。 */
  inputOf(toolCallId: string): unknown {
    return this.#tools.get(toolCallId)?.input
  }

  /**
   * 等入参到齐（最多 `timeoutMs`）：权限请求与带入参的 `tool_call_update` 到达顺序不固定——门前探针 P5S 是入参先到，
   * 开工当日真实冒烟见到权限请求先到 1ms。到齐即返回入参，超时返回 undefined。
   */
  async inputOrWait(toolCallId: string, timeoutMs: number): Promise<unknown> {
    const cached = this.inputOf(toolCallId)
    if (cached !== undefined) return cached
    return new Promise<unknown>(resolve => {
      const timer = setTimeout(() => {
        const list = this.#inputWaiters.get(toolCallId)?.filter(r => r !== done) ?? []
        if (list.length > 0) this.#inputWaiters.set(toolCallId, list)
        else this.#inputWaiters.delete(toolCallId)
        resolve(undefined)
      }, timeoutMs)
      // 不 unref：等的是一次真实的审批决定（至多 timeoutMs），进程不能在等待中途退出把决定吞掉；
      // unref 时只剩这个计时器的事件循环会被 Node 22 判为已排空（CI 上 host-tools 测试即此失败）。
      const done = (input: unknown): void => { clearTimeout(timer); resolve(input) }
      this.#inputWaiters.set(toolCallId, [...(this.#inputWaiters.get(toolCallId) ?? []), done])
    })
  }

  /** 停止：记下此刻未到终态的工具（之后它们的终态只进 raw）。 */
  markStopping(): void {
    for (const [id, entry] of this.#tools) if (!entry.terminal) this.#cancelled.add(id)
  }

  /** 按取消结算：给出每个被停止工具的 `tool_result{status:'cancelled'}`（只给一次）。 */
  settleCancelled(): ExecutorEventDraft[] {
    const drafts: ExecutorEventDraft[] = []
    for (const id of this.#cancelled) {
      const entry = this.#tools.get(id)
      if (entry !== undefined) entry.terminal = true
      drafts.push({ kind: 'tool_result', callId: id, output: { status: 'cancelled' }, status: 'cancelled' })
    }
    this.#cancelled.clear()
    return drafts
  }
}

/** 帧里的标题 / 种类 / `locations`（只收 `path` 为字符串的项；没有的字段不出现）。 */
export function factsOf(update: AcpUpdate): AcpToolCallFacts {
  const locations = Array.isArray(update['locations'])
    ? (update['locations'] as unknown[]).flatMap((l): { path: string; line?: number }[] => {
      if (typeof l !== 'object' || l === null) return []
      const { path, line } = l as { path?: unknown; line?: unknown }
      return typeof path === 'string' ? [{ path, ...(typeof line === 'number' ? { line } : {}) }] : []
    })
    : undefined
  return {
    ...(update.title === undefined ? {} : { title: update.title }),
    ...(update.kind === undefined ? {} : { kind: update.kind }),
    ...(locations === undefined ? {} : { locations }),
  }
}

function isTerminal(status: string | undefined): boolean {
  return status === 'completed' || status === 'failed'
}

function jsonOf(value: unknown): string | undefined {
  try {
    return JSON.stringify(value)
  } catch {
    return undefined
  }
}

function isEmptyObject(value: unknown): boolean {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && Object.keys(value).length === 0
}

/** 非工具类 `session/update` → 事件（文本、思考）；其余一律 raw，原生种类作 `sourceType`。 */
export function mapPlainUpdate(update: AcpUpdate): ExecutorEventDraft {
  if (update.sessionUpdate === 'agent_message_chunk') {
    const text = textOf(update.content)
    if (text !== undefined) return { kind: 'text', delta: text }
  }
  if (update.sessionUpdate === 'agent_thought_chunk') {
    const text = textOf(update.content)
    if (text !== undefined) return { kind: 'thinking', delta: text }
  }
  return { kind: 'raw', sourceType: update.sessionUpdate ?? 'session/update', payload: update }
}

/** `agent/error` 通知 → `error`（R-001 表已有、F007 原映射漏了）。 */
export function agentErrorOf(params: unknown): ExecutorEventDraft {
  const p = (typeof params === 'object' && params !== null ? params : {}) as { message?: unknown; code?: unknown; error?: { message?: unknown } }
  const message = typeof p.message === 'string' ? p.message : typeof p.error?.message === 'string' ? p.error.message : JSON.stringify(params)
  return { kind: 'error', code: 'protocol', message: `agent/error：${message}` }
}
