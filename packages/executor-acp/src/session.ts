/**
 * ACP 会话（F007 FR-001 / FR-005 / FR-006 / FR-007 / design §5）。
 *
 * 状态：`starting` --initialize + session/new|resume|load + 审批核验--> `ready` --prompt--> `running`
 * --request_permission--> `awaiting_approval` --应答--> `running` --prompt 回执--> `idle` / `stopped`；进程退出 → `exited`。
 *
 * 硬约束：阻塞式 `session/prompt` 的回执是轮次结束的唯一依据，只结算一次（晚到的回执、引导那次的回执丢弃）；
 * `session/load` 的重放整段丢弃；每个反向请求都有应答；出站一律先脱敏。进程只来自调用方，本类没有 spawn。
 */

import { ClientSideConnection } from '@agentclientprotocol/sdk'
import { ExecutorServiceError, executorFailure, hostToolsAvailabilityEvent } from '@qiaozhi/orkest-contracts'
import type { ApprovalResponse, ApprovalTier, ExecutorEvent, ExecutorEventDraft, ExecutorId, ExecutorState, SessionRef } from '@qiaozhi/orkest-contracts'

import { mcpServersFor, reportSessionEfforts, withinDeadline } from './session-support.ts'
import { openOrResume } from './session-open.ts'
import type { McpServerSpec } from './session-support.ts'
import { agentErrorOf, configOptionOf, mapPlainUpdate, ToolLedger } from './mapping.ts'
import type { AcpUpdate } from './mapping.ts'
import { PermissionDesk } from './permissions.ts'
import { acpClient } from './client.ts'
import { EventQueue } from './queue.ts'
import { EventSink } from './sink.ts'
import { EARLY_EXIT_DRAIN_MS, StderrTail } from './stderr.ts'
import { TurnDriver } from './turn.ts'
import { processWire } from './wire.ts'
import type { AcpNotification } from './wire.ts'
import { DEFAULT_TIMEOUTS } from './types.ts'
import type { AcpApprovalGate, AcpSessionOptions, AcpTimeouts, AcpToolCallFacts, ExecutorSession, TurnOverrides } from './types.ts'

export { DEFAULT_TIMEOUTS } from './types.ts'
export type { AcpHostToolMount, AcpSessionOptions, AcpTimeouts } from './types.ts'

export class AcpSession implements ExecutorSession {
  readonly executorId: ExecutorId
  /** 本次拉起所按的 CLI 主版本（档案给出；executor-shared 记进所有权记录，F040 FR-008）。 */
  readonly launchMajor: number | undefined
  readonly #o: AcpSessionOptions
  readonly #queue = new EventQueue()
  readonly #sink: EventSink
  readonly #stderr: StderrTail
  readonly #ledger = new ToolLedger()
  readonly #desk: PermissionDesk
  readonly #turns: TurnDriver
  readonly #conn: ClientSideConnection
  readonly #acceptedAt = Date.now()
  readonly timeouts: AcpTimeouts
  #sessionId: string | undefined
  #sessionAgent: string | undefined
  #configOptions: unknown
  #gate: AcpApprovalGate | undefined
  #replaying = false
  #replayDropped = 0
  #exited = false
  #disposed = false
  #failedAtStart = false
  #readyReached = false
  #failureReason = ''
  #starting: Promise<void> | undefined
  readonly #reportedEfforts = new Set<string>()

  constructor(options: AcpSessionOptions) {
    this.launchMajor = options.launchMajor
    this.#o = options
    this.executorId = options.executorId
    this.timeouts = { ...DEFAULT_TIMEOUTS, ...options.timeouts }
    this.#sink = new EventSink(this.#queue, options.redact, this.#acceptedAt)
    this.#stderr = new StderrTail(options.redact)
    if (options.process.stderr !== undefined) this.#stderr.consume(options.process.stderr)
    this.#desk = new PermissionDesk({
      ledger: this.#ledger,
      persistentUnavailable: options.persistentApprovalUnavailable,
      ...(options.hostToolPrefix === undefined ? {} : { hostToolPrefix: options.hostToolPrefix }),
      ...(options.hostTools === undefined ? {} : { onHostToolCall: options.hostTools.onCall }),
      ...(options.approvalSubjectFromToolCall === true ? { subjectWorkspace: options.workspace } : {}),
      emit: draft => { this.emit(draft) },
      status: state => { this.#turns.touch(); this.emitStatus(state) },
    })
    this.#conn = new ClientSideConnection(() => acpClient(this.#desk), processWire(options.process, {
      notification: message => { this.#onNotification(message) },
      unparsed: line => { this.emit({ kind: 'raw', sourceType: 'unparsed', payload: line.slice(0, 500) }) },
      closed: () => undefined,
    }))
    this.#turns = new TurnDriver(this, this.#conn, this.#ledger, this.#desk, options)
    // 核验器在拉起时就已开跑：若会话在用到它之前就失败，它的拒绝不得变成未处理的 rejection。
    options.approvalGate?.catch(() => undefined)
    this.emitStatus('starting')
    void options.process.exit.then(({ code }) => { this.#onExit(`exit code ${String(code)}`) }, () => { this.#onExit('退出状态不可观测') })
  }

  get sessionRef(): SessionRef { return { executorId: this.executorId, sessionId: this.#sessionId ?? this.#o.resumeSessionId ?? '' } }

  get events(): AsyncIterable<ExecutorEvent> { return this.#queue }

  get hostToolsDeclared(): readonly string[] | undefined { return this.#o.hostTools?.names ?? this.#o.textHandoff?.names }

  get hostToolChannel(): 'text_block' | undefined { return this.#o.textHandoff === undefined ? undefined : 'text_block' }

  /** 会话所用 agent（`configOptions` 中 `category = mode` 的当前值）。 */
  get sessionAgent(): string | undefined {
    return this.#sessionAgent
  }

  get closed(): boolean {
    return this.#exited || this.#disposed
  }

  /** ACP 会话 id（`session/new` / `resume` 回执之后才有）。 */
  get acpSessionId(): string | undefined {
    return this.#sessionId
  }

  /** 握手 → 建 / 接会话 → 核验 → ready →（有提示时）首轮。失败即报错并回收进程。幂等：重复调用返回同一个过程。 */
  start(): Promise<void> {
    this.#starting ??= this.#start()
    return this.#starting
  }

  async #start(): Promise<void> {
    try {
      const init = await this.within(this.#conn.initialize({ protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } }), this.timeouts.handshakeMs, 'initialize')
      const mismatch = this.#o.checkAgentInfo?.((init as { agentInfo?: { name?: string; version?: string } }).agentInfo)
      if (mismatch !== undefined) throw new ExecutorServiceError({ code: 'incompatible_version', message: mismatch })
      const changed = this.#o.postLaunchCheck?.() // F041 #50：拉起后隔离复核不过是 protocol，不是版本不符
      if (changed !== undefined) throw new ExecutorServiceError({ code: 'protocol', message: changed })
      const mcpServers = await mcpServersFor(this.#o.hostTools, draft => { this.emit(draft) }, this.#o.textHandoff)
      await this.#openSession(init.agentCapabilities, mcpServers)
      if (this.#o.hostTools !== undefined && mcpServers.length > 0) this.emit(hostToolsAvailabilityEvent({ available: this.#o.hostTools.names }))
      if (this.#o.model !== undefined || this.#o.effort !== undefined) await this.applyOverrides({ ...(this.#o.model === undefined ? {} : { model: this.#o.model }), ...(this.#o.effort === undefined ? {} : { effort: this.#o.effort }) })
      if (this.#o.approvalGate !== undefined) this.#gate = await this.#o.approvalGate
      const verdict = this.verify()
      if (!verdict.ok) throw new Error(verdict.reason)
      if (this.#o.prompt.length > 0) await this.beforeTurn(undefined) // F040-CODE-027：首轮之前（拉起档）；只为接管 / 复活时不查
    } catch (error) {
      if (this.closed) return
      this.#failedAtStart = true
      this.#failureReason = `${executorFailure(error).message}${this.#stderr.note()}`
      this.emit({ kind: 'error', code: error instanceof ExecutorServiceError && error.code === 'incompatible_version' ? 'incompatible_version' : 'protocol', message: this.#failureReason })
      await this.#o.process.terminate().catch(() => undefined)
      return
    }
    if (this.closed) return
    this.#readyReached = true
    this.emitStatus('ready')
    // TR-001 首响分段：拉起前各步（档案给）+ 握手到就绪的总耗时。
    this.emit({ kind: 'raw', sourceType: 'orkest/launch-timings', payload: { ...this.#o.timings, readyMs: Date.now() - this.#acceptedAt } })
    if (this.#o.prompt.length > 0) this.#turns.begin(this.#o.prompt)
  }

  /** 审批核验（首轮之前；mode 变更后的下一轮之前）：不通过即不发 prompt。 */
  verify(): { ok: true } | { ok: false; reason: string } {
    if (this.#gate === undefined) return { ok: true }
    const verdict = this.#gate(this.#sessionAgent, { modes: configOptionOf(this.#configOptions, 'mode')?.values ?? [] })
    return verdict.ok ? { ok: true } : { ok: false, reason: `审批核验不通过，不发首轮：${verdict.reason}` }
  }

  async steer(message: string): Promise<void> {
    await this.#ready('引导')
    this.#turns.steer(message)
  }

  async stop(): Promise<void> {
    await this.#ready('停止')
    await this.#turns.stop()
  }

  async approve(response: ApprovalResponse): Promise<void> {
    this.#requireAlive('应答审批')
    this.#desk.approve(response)
  }

  async continue(prompt: string, overrides?: TurnOverrides): Promise<void> {
    await this.#ready('续派')
    await this.#turns.continueWith(prompt, overrides)
  }

  async dispose(): Promise<void> {
    if (this.#disposed) return
    this.#disposed = true
    this.#turns.halt()
    this.#desk.cancelAll()
    try { this.#o.process.endStdin() } catch { /* 已关闭 */ }
    await this.#o.process.terminate().catch(() => undefined)
    this.#queue.close()
  }

  /** 会话配置覆盖（模型 / 深度）：经 `session/set_config_option`，T005 实测当场生效。 */
  /** 每轮发出 prompt 之前的检查（F040-CODE-027）：结论事件记到本轮；抛错即本轮不发。 */
  async beforeTurn(tier: ApprovalTier | undefined): Promise<void> { const draft = await this.#o.beforeTurn?.(tier); if (draft !== undefined) this.emit(draft) }

  async applyOverrides(overrides: TurnOverrides): Promise<void> {
    const sessionId = this.#sessionId
    if (sessionId === undefined) return
    for (const [category, requested] of [['model', overrides.model], ['thought_level', overrides.effort]] as const) {
      if (requested === undefined) continue
      const option = configOptionOf(this.#configOptions, category)
      if (option === undefined) throw new ExecutorServiceError({ code: 'unsupported', message: `${this.#o.displayName} 会话没有 ${category} 配置项：无法按轮指定 ${requested}` })
      const value = this.#o.toConfigValue === undefined ? requested : this.#o.toConfigValue(category, requested, this.#configOptions) // F041：档案翻译成 agent 原值；undefined = 广告里没有
      if (value === undefined || (option.values.length > 0 && !option.values.includes(value))) throw new ExecutorServiceError({ code: 'unsupported', message: `${this.#o.displayName} 不支持 ${category} = ${requested}（可选：${option.values.join('、')}）` })
      if (option.currentValue === value) continue
      const result = await this.within(this.#conn.setSessionConfigOption({ sessionId, configId: option.id, value }), this.timeouts.sessionMs, 'session/set_config_option')
      this.#adoptConfig((result as { configOptions?: unknown }).configOptions)
    }
  }

  /** 事件出口：先脱敏再打时序戳（脱敏见 `sink.ts`，design §4「脱敏」）。 */
  emit(draft: ExecutorEventDraft): void {
    this.#sink.emit(draft)
  }

  emitStatus(state: ExecutorState): void {
    const sessionId = this.sessionRef.sessionId
    this.emit({ kind: 'status', state, ...(sessionId.length > 0 ? { sessionId } : {}) })
  }

  /** 给协议调用加时限：超时即抛（调用方按 protocol 结算）。 */
  within<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
    return withinDeadline(promise, ms, this.#o.displayName, what, this.#o.process.exit)
  }

  /** 进程回收（取消无回执等致命情形）。 */
  terminate(): void {
    void this.#o.process.terminate().catch(() => undefined)
  }

  forbidden(toolCall: AcpToolCallFacts): string | undefined {
    return this.#o.isForbiddenToolCall?.(toolCall)
  }

  async #openSession(capabilities: unknown, mcpServers: McpServerSpec[]): Promise<void> {
    await openOrResume({
      conn: this.#conn,
      options: this.#o,
      sessionMs: this.timeouts.sessionMs,
      within: (promise, ms, what) => this.within(promise, ms, what),
      setSessionId: id => { this.#sessionId = id },
      adoptConfig: options => { this.#adoptConfig(options) },
      setReplaying: on => { this.#replaying = on },
      replayDropped: () => this.#replayDropped,
      emit: draft => { this.emit(draft) },
    }, capabilities, mcpServers)
  }

  #adoptConfig(configOptions: unknown): void {
    if (configOptions === undefined || configOptions === null) return
    this.#configOptions = configOptions
    reportSessionEfforts(configOptions, this.#reportedEfforts, this.#o.onSessionEfforts)
    const mode = configOptionOf(configOptions, 'mode')?.currentValue
    if (mode !== undefined) this.#setAgent(mode)
  }

  #setAgent(agent: string): void {
    if (this.#sessionAgent !== undefined && this.#sessionAgent !== agent) this.#turns.needsReverify()
    this.#sessionAgent = agent
  }

  #onNotification(message: AcpNotification): void {
    if (message.method === 'session/update') {
      if (this.#replaying) { this.#replayDropped += 1; return }
      const update = ((message.params ?? {}) as { update?: AcpUpdate }).update ?? {}
      this.#turns.touch(update)
      this.#onUpdate(update)
      return
    }
    if (message.method === 'agent/error') { this.emit(agentErrorOf(message.params)); return }
    this.emit({ kind: 'raw', sourceType: message.method, payload: message.params })
  }

  #onUpdate(update: AcpUpdate): void {
    switch (update.sessionUpdate) {
      case 'tool_call':
        this.#turns.toolCall(update)
        return
      case 'tool_call_update':
        this.#turns.toolUpdate(update) // 结果帧：宿主工具旁路与逐次审批的运行期闸都在这里（F041）
        return
      case 'config_option_update':
        this.#adoptConfig(update.configOptions)
        break
      case 'current_mode_update':
        if (typeof update.currentModeId === 'string') this.#setAgent(update.currentModeId)
        break
      case 'usage_update': this.#turns.observeUsage(update); break // F014 T016：上下文占用，照旧进 raw
      default: break
    }
    this.emit(mapPlainUpdate(update))
  }

  /**
   * 控制面先等握手完成：接管时 `open()` 立即返回，Core 可能在 `session/resume` 回执之前就续派（真实握手约 3–20s）。
   * 握手失败 → protocol（带原因）；进程已退出 / 已释放 → 结构化拒绝。
   */
  async #ready(action: string): Promise<void> {
    this.#requireAlive(action)
    await this.#starting
    this.#requireAlive(action)
    if (this.#failedAtStart || this.#sessionId === undefined) {
      throw new ExecutorServiceError({ code: 'protocol', message: `${this.#o.displayName} 会话未能就绪，无法${action}：${this.#failureReason || '会话尚未建立'}` })
    }
  }

  #requireAlive(action: string): void {
    if (this.#exited) throw new ExecutorServiceError({ code: 'process_exit', message: `${this.#o.displayName} 进程已退出，无法${action}` })
    if (this.#disposed) throw new ExecutorServiceError({ code: 'not_deliverable', message: `${this.#o.displayName} 会话已释放，无法${action}` })
  }

  #onExit(status: string): void {
    if (this.#exited) return
    this.#exited = true
    this.#desk.cancelAll()
    const inFlight = this.#turns.halt()
    if (this.#disposed) return
    // 启动期退出要在这里报：#start 的 catch 晚于本处执行，那时队列已关、原因会被丢掉。
    const startup = !inFlight && !this.#readyReached && !this.#failedAtStart
    // 档案要解读启动期退出（参数不被认，F040 FR-001）时先等 stderr 读完（有上限）：原因常在最后几行。
    if (startup && this.#o.explainEarlyExit !== undefined) void this.#stderr.drained(EARLY_EXIT_DRAIN_MS).then(() => { this.#finishExit(status, inFlight, startup) })
    else this.#finishExit(status, inFlight, startup)
  }

  #finishExit(status: string, inFlight: boolean, startup: boolean): void {
    const explained = startup ? this.#o.explainEarlyExit?.(this.#stderr.lines) : undefined
    if (this.#stderr.lines.length > 0) this.emit({ kind: 'raw', sourceType: 'orkest/stderr-tail', payload: { lines: [...this.#stderr.lines] } })
    if (inFlight) this.emit({ kind: 'error', code: 'process_exit', message: `${this.#o.displayName} 进程在轮次进行中退出（${status}）${this.#stderr.note()}` })
    else if (startup) this.emit({ kind: 'error', code: explained === undefined ? 'process_exit' : 'incompatible_version', message: explained ?? `${this.#o.displayName} 进程在启动期间退出（${status}）${this.#stderr.note()}` })
    this.emitStatus('exited')
    this.#queue.close()
  }
}
