/**
 * 统一事件流 → dsh session 事件（ADR-0009 §3 路径①）。
 *
 * 从 `spikes/render-agent/src/mapping.ts` 的**已验证映射重写**而来（不复制 spike 文件），
 * 三处产品化差异：
 *  1. 从「把一整段脚本翻完」变成**有状态的逐事件映射**（真实执行是活的流）；
 *  2. 打开一轮时写 `user/message`（带投递来源的 `rpcId`），与 design §5 的投递纪律一致；
 *  3. `error` / `stopped` / `exited` 关轮时给出**如实的 `TurnEndReason`**，不再一律
 *     `completed`——把失败轮记成正常结束会让轨迹视图说谎。
 *
 * **`approval_request` / `input_request` 不写 session 事件**（与 F001 T018 的结论一致）：
 * dsh 的审批是活跃控制通道上的反向请求，不是会话事件；伪造一条 `user/message` 或
 * `system/message` 会在日志里留下从未发生过的输入，而 `system/message` 还会参与系统
 * 提示投影。它们走统一事件流与遥测，由消费方（F003 的 Room）渲染成可交互卡片。
 *
 * **生命周期关系按 dsh V4 读盘校验写**（BUG-20261005005；规则见上游 0.2.1
 * `session-format-v3-to-v4/src/relationships.ts`，0.1.6 的 `interruptedTurnClosers` 也靠同一组声明块认未返回的调用）：
 *  - step 是轮内编号，每轮从 1 起；消息 id 的唯一性靠跨轮递增的 `seq`；
 *  - 每个 `tool/call` 之前，本 step 的 assistant 消息带同 id / name / arguments 的 `tool-call` 声明块；
 *  - 关轮前先给未返回的工具调用补一条 `isError` 结果；之后晚到的真实结果不再写入（V4 不允许结果落在已关闭的 step）。
 * 违反任何一条执行期都不报错，升级后重启读盘才判会话损坏。
 *
 * **结果状态保真**（F018 T016，design §4「结果状态保真」）：错误标志按统一事件的 `status` 写（`failed` / `cancelled` → true），
 * 关轮补写的结果正文一律是 {@link UNRETURNED_TOOL_RESULT_TEXT}——读时派生据这两样区分「已执行 / 未成功 / 未知」。
 *
 * **工具入参补充（`tool_input`）的载体是该调用 `tool/result` 的 `data.meta[TOOL_INPUT_META_KEY]`**，不是一条新事件类型：
 *  - 会话格式只认已知事件类型；未知类型须带信封上的 `ignorable` 标记才能读回，而 `Session.append` 不暴露这个标记
 *    （0.1.6 与 0.2.1 同）。实测：写 `orkest/tool-input` 时 append 照收，JSONL 重开读盘即以「unknown to this harness and
 *    not marked ignorable」拒绝整个会话——正是「执行期不报错、重启才判损坏」。
 *  - `tool/result.meta` 是上游给工具私有展示数据留的 JSON 槽（V3 / V4 都有，V3→V4 迁移原样保留），核心不解释它；
 *    键名带 `orkest_` 前缀，上游同名工具的展示器按自己的形状收窄、对不上即回落通用卡片。
 *  - 只追加：已写的 `tool/call` 与声明块一字不动（V4 不允许改写已落盘声明）；补充先记在本映射器里，随该调用的结果
 *    （真实结果或关轮补写）一起落盘。没有可挂的结果（未声明的调用、结果之后才到）即不落盘，读时显示「入参未记录」。
 */

import { TOOL_INPUT_META_KEY, UNRETURNED_TOOL_RESULT_TEXT, turnModelOf } from '@qiaozhi/orkest-contracts'
import type { ExecutorEvent, TokenUsage } from '@qiaozhi/orkest-contracts'

/** 补写正文与入参补充键（定义在契约包：读时派生在另一个插件里，不得 value-import 本包，静默失效 #5）。 */
export { UNRETURNED_TOOL_RESULT_TEXT, TOOL_INPUT_META_KEY }

/** 本映射产生的 dsh session 事件类型。 */
export type MappedEventType =
  | 'user/message'
  | 'turn/start'
  | 'turn/end'
  | 'step/start'
  | 'step/end'
  | 'assistant/message'
  | 'tool/call'
  | 'tool/result'

/** 一次 `session.append` 调用：类型、JSON 数据与 surface 意图。 */
export interface MappedEvent {
  readonly type: MappedEventType
  readonly data: unknown
  /** 只有 surface 事件（消息类）才带，dsh 要求必填。 */
  readonly surfaceOp?: 'append'
}

/** 关轮原因（`turn/end` 的 data.reason），形状取自 dsh `TurnEndReason`。 */
export type MapperTurnEndReason =
  | { readonly kind: 'completed' }
  | { readonly kind: 'aborted'; readonly reason: { readonly kind: 'user' | 'disposed' | 'parent' } }
  | { readonly kind: 'error'; readonly error: { readonly message: string; readonly code: string } }

/** 映射器配置。 */
export interface MapperOptions {
  /** dsh session id：消息 id 的前缀，保证跨会话不撞。 */
  readonly sessionId: string
  /** 执行器 id（写入 assistant 消息的 source.provider）。 */
  readonly executorId: string
  /** CLI 报告的模型 id（原样写入，不美化）。 */
  readonly model: string
}

interface Block {
  type: 'text' | 'reasoning'
  text: string
}

/** 调用方不知道模型时的占位（跨实例接管）：`resuming` 用已落盘的 assistant 模型替换它。 */
export const UNKNOWN_MODEL = 'unknown'

/** assistant 消息里的工具声明块（形状取自 dsh `ToolCallBlock`：`arguments` 是原始 JSON 字符串）。 */
interface ToolCallBlock {
  readonly type: 'tool-call'
  readonly id: string
  readonly name: string
  readonly arguments: string
}

/**
 * 有状态映射器：一个实例对应一个会话，逐事件产出 session 事件。
 *
 * 用法：`beginTurn(prompt)` → 多次 `push(event)` → `endTurn(reason)`；
 * `push` 内部遇到 `turn_completed` / 终止类 `status` 会自动关轮（幂等）。
 */
export class SessionEventMapper {
  private turn = 0
  private step = 0
  private open = false
  private seq = 0
  private blocks: Block[] = []
  /** 本轮已声明、尚未返回结果的工具调用（关轮前要补错误结果）。 */
  private readonly pendingCalls = new Set<string>()
  /** 尚未落盘的工具入参补充（随该调用的结果写进 `meta`，见文件头）。 */
  private readonly lateInputs = new Map<string, unknown>()

  private readonly options: MapperOptions
  /** 写进 assistant 消息 `source.model` 的模型：缺省取请求的组合模型，执行器报告本轮实际模型后改用它（F008 D2）。 */
  private model: string

  /**
   * @param options - 会话 / 执行器 / 模型标识。
   */
  constructor(options: MapperOptions) {
    this.options = options
    this.model = options.model
  }

  /**
   * 接管恢复的会话用：轮号与 id 序号接着已落盘的事件往下编（BUG-20261005004）。
   * 从 0 重来的话，续接这一轮的消息 id 与轮号会和旧轮撞号（`…-user-1-1-1` 出现两次）。
   * step 不接着编：它是轮内编号，新一轮从 1 起（BUG-20261005005）。
   * @param options - 会话 / 执行器 / 模型标识。
   * @param events - 会话里已有的事件（`session.snapshotEvents(0)`）；空数组即全新会话。
   */
  static resuming(options: MapperOptions, events: readonly unknown[]): SessionEventMapper {
    const mapper = new SessionEventMapper(options)
    const prefix = `${options.sessionId}-`
    let lastModel: string | undefined
    for (const event of events) {
      const data = (event as { data?: { turn?: unknown; id?: unknown; message?: { id?: unknown; role?: unknown; source?: { model?: unknown } } } }).data
      if (typeof data?.turn === 'number') mapper.turn = Math.max(mapper.turn, data.turn)
      const id = data?.id ?? data?.message?.id
      if (typeof id === 'string' && id.startsWith(prefix)) mapper.seq = Math.max(mapper.seq, Number(id.slice(id.lastIndexOf('-') + 1)) || 0)
      const model = data?.message?.role === 'assistant' ? data.message.source?.model : undefined
      if (typeof model === 'string' && model.length > 0 && model !== UNKNOWN_MODEL) lastModel = model
    }
    // 跨实例接管不知道组合模型（F008-CODE-001）：接着已落盘的最后一个 assistant 模型往下记，不写 unknown——
    // 否则续派那一轮被记成 unknown，Room 按 D2 注明「本轮使用 unknown（与会话开始时不同）」。
    if (options.model === UNKNOWN_MODEL && lastModel !== undefined) mapper.model = lastModel
    return mapper
  }

  /** 当前轮号（0 = 还没开过轮）。 */
  get currentTurn(): number {
    return this.turn
  }

  /** 是否有未闭合的轮。（接管修复与测试都要读它。） */
  get turnOpen(): boolean {
    return this.open
  }

  private nextId(prefix: string): string {
    this.seq += 1
    return `${this.options.sessionId}-${prefix}-${this.turn}-${this.step}-${this.seq}`
  }

  private pushBlock(type: Block['type'], delta: string): void {
    const last = this.blocks.at(-1)
    if (last?.type === type) last.text += delta
    else this.blocks.push({ type, text: delta })
  }

  private flushAssistant(usage?: TokenUsage, toolCall?: ToolCallBlock): MappedEvent[] {
    if (this.blocks.length === 0 && toolCall === undefined) return []
    const event: MappedEvent = {
      type: 'assistant/message',
      data: {
        turn: this.turn,
        step: this.step,
        message: {
          id: this.nextId('assistant'),
          role: 'assistant',
          source: { kind: 'model', provider: this.options.executorId, model: this.model },
          content: [...this.blocks.map(block => ({ type: block.type, text: block.text })), ...(toolCall === undefined ? [] : [toolCall])],
        },
        stream: [],
        ...(usage === undefined ? {} : { usage }),
      },
      surfaceOp: 'append',
    }
    this.blocks = []
    return [event]
  }

  /** 开一轮：写用户消息与 turn/step 边界。 */
  beginTurn(prompt: string, source?: { readonly rpcId?: string }): readonly MappedEvent[] {
    const out: MappedEvent[] = []
    if (this.open) out.push(...this.endTurn({ kind: 'completed' }))
    this.turn += 1
    this.step = 1
    out.push({
      type: 'user/message',
      data: {
        id: this.nextId('user'),
        role: 'user',
        source: source?.rpcId === undefined ? { kind: 'user' } : { kind: 'user', rpcId: source.rpcId },
        content: [{ type: 'text', text: prompt }],
      },
      surfaceOp: 'append',
    })
    out.push({ type: 'turn/start', data: { turn: this.turn } })
    out.push({ type: 'step/start', data: { turn: this.turn, step: this.step } })
    this.open = true
    return out
  }

  /** 尚未开轮就直接来了事件（例如接管后 CLI 自己开始一轮）：补开边界但不伪造用户消息。 */
  private ensureOpen(): MappedEvent[] {
    if (this.open) return []
    this.turn += 1
    this.step = 1
    this.open = true
    return [
      { type: 'turn/start', data: { turn: this.turn } },
      { type: 'step/start', data: { turn: this.turn, step: this.step } },
    ]
  }

  /** 关轮：先冲刷累积的 assistant 内容，给未返回的工具调用补错误结果，再写 step/end 与 turn/end（幂等）。 */
  endTurn(reason: MapperTurnEndReason, usage?: TokenUsage): readonly MappedEvent[] {
    if (!this.open) return []
    const out = [...this.flushAssistant(usage)]
    // 正文一律用导出常量（关轮原因在 turn/end 里）：读时派生据它判「未知」，原因各写各的就认不出来了。
    // toolResultEvent 会删掉当前项；遍历 Set 时删除当前元素是规范定义的安全操作。
    for (const callId of this.pendingCalls) out.push(this.toolResultEvent(callId, UNRETURNED_TOOL_RESULT_TEXT, true))
    out.push({ type: 'step/end', data: { turn: this.turn, step: this.step } })
    out.push({ type: 'turn/end', data: { turn: this.turn, reason } })
    this.open = false
    return out
  }

  /**
   * 消费一个统一事件，返回要 append 的 session 事件（可能为空）。
   * @param event - 适配器产出的统一事件。
   */
  push(event: ExecutorEvent): readonly MappedEvent[] {
    switch (event.kind) {
      case 'status': {
        if (event.state === 'running' || event.state === 'awaiting_approval' || event.state === 'awaiting_input') return this.ensureOpen()
        if (event.state === 'stopped') return this.endTurn({ kind: 'aborted', reason: { kind: 'user' } })
        if (event.state === 'exited') return this.endTurn({ kind: 'aborted', reason: { kind: 'disposed' } })
        if (event.state === 'idle') return this.endTurn({ kind: 'completed' })
        return []
      }
      case 'thinking':
        return [...this.ensureOpen(), ...this.pushBlockAndReturn('reasoning', event.delta)]
      case 'text':
        return [...this.ensureOpen(), ...this.pushBlockAndReturn('text', event.delta)]
      case 'tool_use': {
        const args = typeof event.input === 'string' ? event.input : JSON.stringify(event.input ?? null)
        const out = [...this.ensureOpen()]
        // 同一 id 重复上报（不应发生）只记一次：V4 不允许重复声明。
        if (this.pendingCalls.has(event.callId)) return out
        out.push(...this.flushAssistant(undefined, { type: 'tool-call', id: event.callId, name: event.name, arguments: args }))
        this.pendingCalls.add(event.callId)
        out.push({
          type: 'tool/call',
          data: { turn: this.turn, step: this.step, callId: event.callId, name: event.name, arguments: args },
        })
        return out
      }
      case 'tool_result': {
        // 只接已声明、本轮仍在等的调用；关轮后晚到的结果不写（V4 要求结果落在调用所在的打开 step）。
        if (!this.open || !this.pendingCalls.has(event.callId)) return []
        // 结果状态保真：同一 rawOutput 的失败与成功只能靠错误标志区分（ACP 的 failed / cancelled 原样进 status）。
        const failed = event.status === 'failed' || event.status === 'cancelled'
        return [this.toolResultEvent(event.callId, typeof event.output === 'string' ? event.output : JSON.stringify(event.output ?? null), failed)]
      }
      case 'tool_input':
        this.rememberInput(event.callId, event.input)
        return []
      case 'turn_completed':
        return this.endTurn({ kind: 'completed' }, event.usage)
      case 'error':
        return this.endTurn({ kind: 'error', error: { message: event.message, code: event.code } })
      case 'raw': {
        // 见文件头：不写 session 事件；本轮实际模型只改映射器状态（F008 D2：模型由 CLI 决定的执行器）。
        const turnModel = turnModelOf(event)
        if (turnModel !== undefined) this.model = turnModel.model
        return []
      }
      case 'approval_request':
      case 'input_request':
        return []
    }
  }

  /**
   * 记下一条工具入参补充：只接本轮已声明、尚未返回的调用，且只记第一条（补充只追加，不覆盖）。
   * 先做一次 JSON 往返：`Session.append` 拒收非无损 JSON 的数据，带进结果会让整条结果写不进去。
   */
  private rememberInput(callId: string, input: unknown): void {
    if (!this.open || !this.pendingCalls.has(callId) || this.lateInputs.has(callId)) return
    let json: unknown
    try {
      json = JSON.parse(JSON.stringify(input ?? null)) as unknown
    } catch {
      return
    }
    this.lateInputs.set(callId, json)
  }

  private pushBlockAndReturn(type: Block['type'], delta: string): MappedEvent[] {
    this.pushBlock(type, delta)
    return []
  }

  /**
   * 一条 V4 形状的工具结果（F035 FR-002，design §4）：`role:'tool'`，`toolCallId` 必须等于 `source.callId`（否则读盘报
   * `mismatched tool call ids`），错误标志在消息上，内容块直接是文本。dsh 0.2.1 写入即按 V4 准入校验，V3 形状当场被拒。
   */
  private toolResultEvent(callId: string, text: string, isError: boolean): MappedEvent {
    this.pendingCalls.delete(callId)
    const input = this.lateInputs.get(callId)
    const hasInput = this.lateInputs.delete(callId)
    return {
      type: 'tool/result',
      data: {
        turn: this.turn,
        step: this.step,
        message: {
          id: this.nextId('tool'),
          role: 'tool',
          source: { kind: 'tool', callId },
          toolCallId: callId,
          ...(isError ? { isError: true } : {}),
          content: [{ type: 'text', text }],
        },
        ...(hasInput ? { meta: { [TOOL_INPUT_META_KEY]: input } } : {}),
      },
      surfaceOp: 'append',
    }
  }
}
