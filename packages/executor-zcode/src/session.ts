/**
 * zcode 会话（F008 FR-003 / FR-004 / FR-007 / FR-012 / design §4–§5）。
 *
 * 启动：私有库正向核验 →（有宿主工具时）`mcp/list` 连接模式预检 → `session/create{mode:"build", toolDenylist, mcpServers?}`
 *（或接管：`session/resume` → `setMode build` → `session/read` 核对）→ 深度 `setThoughtLevel{persist:false}` →
 * `session/subscribe` → ready → 首轮 `session/send{toolDenylist}`。偏好请求在反向处理器里同步应答。
 * 从不调 `session/setModel`、`session/create` 从不带 `model`（#17）；从不传 `toolAllowlist`（FR-002）。
 * 停止与追加不可用：同步抛 `unsupported`，不下发（第二道保证；第一道是共享层能力闸）。
 * 进程只来自调用方（`spawnMember`），本类没有 spawn。
 */

import { CLI_DEFAULT_MODEL, ExecutorServiceError, hostToolsAvailabilityEvent, stampEvent, turnModelEvent } from '@qiaozhi/orkest-contracts'
import type { ApprovalResponse, ExecutorEvent, ExecutorEventDraft, ExecutorId, ExecutorState, InputAnswer, SessionRef } from '@qiaozhi/orkest-contracts'

import { effortRefusal, idleTimeoutMessage, processExitMessage, rpcFailureOf, turnFailureOf } from './failures.ts'
import { InteractionDesk } from './interaction.ts'
import { awaitPrivateDb, mergeDenylist } from './isolation.ts'
import { EXIT_SETTLE_WAIT_MS, settledWithin } from './stderr.ts'
import { createSession, fetchToolInput, preflightHostTools, resumeSession } from './bootstrap.ts'
import { ZcodeEventMapper, modelNameOf } from './mapper.ts'
import type { ZcodeSessionEvent } from './mapper.ts'
import { ZCODE_RUNTIME_PREFERENCES } from './preferences.ts'
import { EventQueue } from './queue.ts'
import { TurnState } from './turn.ts'
import type { ZcodeSessionOptions } from './session-options.ts'
import type { ExecutorSession, TurnOverrides } from './types.ts'

const UNSUPPORTED = (what: string, displayName: string): ExecutorServiceError =>
  new ExecutorServiceError({ code: 'unsupported', message: `${displayName} 不支持${what}：运行时收到后回执成功却不生效（R-001 §6.2），Orkest 不下发`, details: { capability: what === '停止' ? 'stop' : 'steer_followup' } })

export class ZcodeSession implements ExecutorSession {
  readonly executorId: ExecutorId
  readonly #o: ZcodeSessionOptions
  readonly #queue = new EventQueue()
  readonly #mapper = new ZcodeEventMapper()
  readonly #desk: InteractionDesk
  readonly #turn: TurnState
  readonly #acceptedAt = Date.now()
  #sessionId: string | undefined
  #model: string | undefined
  #chain: Promise<void> = Promise.resolve()
  #starting: Promise<void> | undefined
  #failedReason: string | undefined
  #exited = false
  #closedReported = false
  #disposed = false
  #idleKilled = false
  #exitStatus: ExecutorState | undefined
  /** 退出状态（退出码 + stderr 尾部），退出后的拒绝原因带上它（BUG-20261010003）。 */
  #exitReason: string | undefined
  readonly #exitHandled: Promise<void>
  readonly #diagnosed = new Set<string>()
  #providerHeadersAsked = false

  constructor(options: ZcodeSessionOptions) {
    this.#o = options
    this.executorId = options.executorId
    this.#desk = new InteractionDesk({
      persistentUnavailable: options.persistentApprovalUnavailable,
      ...(options.hostTools === undefined ? {} : { onHostToolCall: options.hostTools.onCall }),
      emit: draft => { this.#emit(draft) },
      failTurn: reason => { this.#failTurn(reason) },
      changed: () => { this.#pendingChanged() },
    })
    const desk = this.#desk
    this.#turn = new TurnState({ get waiting() { return desk.waiting }, idleExpired: () => { this.#idleExpired() } }, options.timeouts.turnIdleMs)
    const conn = options.client.connection
    conn.handle('session/requestRuntimePreferences', () => ({ result: ZCODE_RUNTIME_PREFERENCES }))
    conn.handle('interaction/requestPermission', params => this.#desk.permission(params))
    conn.handle('interaction/requestUserInput', params => this.#desk.userInput(params))
    this.#emitStatus('starting')
    // 进程退出：先等 stderr 读完（有上限），原因附上退出码与 stderr 尾部再结算（BUG-20261010003）。
    const exited = (status: string): Promise<void> => conn.stderrSettled().then(() => { this.#onExit(`${status}${conn.stderr.note()}`) })
    this.#exitHandled = options.client.process.exit.then(({ code }) => exited(`exit code ${String(code)}`), () => exited('退出状态不可观测'))
  }

  get sessionRef(): SessionRef {
    return { executorId: this.executorId, sessionId: this.#sessionId ?? this.#o.resumeSessionId ?? '' }
  }

  get events(): AsyncIterable<ExecutorEvent> {
    return this.#queue
  }

  get hostToolsDeclared(): readonly string[] | undefined {
    return this.#o.hostTools?.names
  }

  /** 会话开始时的模型（`session/create` 回执），之后按每轮 `modelRef` 更新（FR-009）。 */
  get model(): string | undefined {
    return this.#model
  }

  /** 收到一条通知（传输层的 `notification` 出口；按到达顺序串行处理）。 */
  notify(method: string, params: Record<string, unknown>): void {
    if (method !== 'session/event') return
    const event = params as unknown as ZcodeSessionEvent
    if (this.#sessionId !== undefined && event.sessionId !== undefined && event.sessionId !== this.#sessionId) return
    this.#chain = this.#chain.then(() => this.#onEvent(event)).catch(() => undefined)
  }

  /**
   * 传输层诊断 → raw（未识别的反向请求每种方法每进程一条，不静默、不打扰用户）。
   * 运行时向客户端要 provider 请求头（StartPlan 类 provider）时记下，本轮失败按「Orkest 不支持该 provider 形态」说明。
   */
  diagnostic(kind: string, detail: Record<string, unknown>): void {
    if (kind === 'unhandled-reverse-request') {
      const method = String(detail['method'] ?? '')
      if (method === 'interaction/requestProviderRuntimeHeaders') this.#providerHeadersAsked = true
      const key = `${kind}:${method}`
      if (this.#diagnosed.has(key)) return
      this.#diagnosed.add(key)
    }
    if (this.#closed) return
    this.#emit({ kind: 'raw', sourceType: `orkest/zcode-${kind}`, payload: detail })
  }

  /** 启动（幂等）。 */
  start(): Promise<void> {
    this.#starting ??= this.#start()
    return this.#starting
  }

  async #start(): Promise<void> {
    const o = this.#o
    const conn = o.client.connection
    const workspace = { workspaceKey: o.workspace, workspacePath: o.workspace }
    try {
      await awaitPrivateDb(o.client.privateDbPath, { exited: o.client.process.exit, timeoutMs: o.timeouts.privateDbMs })
      let mcpServers = await preflightHostTools(conn, workspace, o.hostTools, o.timeouts.requestMs, draft => { this.#emit(draft) })
      if (o.resumeSessionId === undefined) {
        const created = await createSession(conn, workspace, mcpServers, o.timeouts.sessionMs, draft => { this.#emit(draft) }, () => { mcpServers = [] })
        if (created.session?.mode !== 'build') throw new Error(`会话模式为 ${String(created.session?.mode)}，Orkest 只在 build 模式下运行成员`)
        if (typeof created.session.sessionId !== 'string') throw new Error('session/create 回执没有 sessionId')
        this.#sessionId = created.session.sessionId
        this.#model = modelNameOf(created.session.model)
      } else {
        this.#sessionId = o.resumeSessionId
        this.#model = await resumeSession(conn, o.resumeSessionId, mcpServers, o.timeouts)
      }
      if (mcpServers.length > 0 && o.hostTools !== undefined) this.#emit(hostToolsAvailabilityEvent({ available: o.hostTools.names }))
      if (o.effort !== undefined) await this.#setEffort(o.effort)
      await conn.request('session/subscribe', { sessionId: this.#sessionId, deliveryKind: 'desktop-continuous' }, o.timeouts.requestMs)
    } catch (error) {
      if (this.#closed) return
      // 进程已退出（stdout 断了）：由 #onExit 带退出码与 stderr 尾部结算为「启动期间退出」，这里不另发 error。
      if (o.client.connection.closed && await settledWithin(this.#exitHandled, EXIT_SETTLE_WAIT_MS) && this.#closed) return
      const failure = rpcFailureOf(error)
      this.#failedReason = failure.message
      this.#emit({ kind: 'error', code: failure.code, message: failure.message })
      await this.#terminate()
      return
    }
    if (this.#closed) return
    this.#emitStatus('ready')
    if (this.#model !== undefined) this.#emit(turnModelEvent({ model: this.#model }))
    this.#emit({ kind: 'raw', sourceType: 'orkest/launch-timings', payload: { ...o.timings, readyMs: Date.now() - this.#acceptedAt, ...(this.#model === undefined ? {} : { model: this.#model }) } })
    if (o.prompt.length > 0) await this.#send(o.prompt)
  }

  async steer(message: string): Promise<void> {
    void message
    throw UNSUPPORTED('运行中追加', this.#o.displayName)
  }

  async stop(): Promise<void> {
    throw UNSUPPORTED('停止', this.#o.displayName)
  }

  async approve(response: ApprovalResponse): Promise<void> {
    this.#requireAlive('应答审批')
    this.#desk.approve(response)
  }

  /** 回送对提问的作答 / 跳过（FR-006 / IR-003）。 */
  async answerInput(answer: InputAnswer): Promise<void> {
    this.#requireAlive('回答提问')
    this.#desk.answerInput(answer)
  }

  async continue(prompt: string, overrides?: TurnOverrides): Promise<void> {
    await this.#ready('续派')
    if (this.#turn.active) throw new ExecutorServiceError({ code: 'session_busy', message: '会话已有一轮在飞：同一时刻只允许一轮' })
    if (prompt.length === 0) throw new ExecutorServiceError({ code: 'not_deliverable', message: '空提示不构成一轮：拒绝而不是发一条空消息' })
    if (overrides?.model !== undefined && overrides.model !== CLI_DEFAULT_MODEL) {
      throw new ExecutorServiceError({ code: 'unsupported', message: `${this.#o.displayName} 不支持按轮指定模型：模型固定为 zcode 当前默认（换模型会改写用户的 zcode 配置）`, details: { capability: 'per_turn_model' } })
    }
    if (overrides?.effort !== undefined) await this.#setEffort(overrides.effort)
    await this.#send(prompt)
  }

  async dispose(): Promise<void> {
    if (this.#disposed) return
    this.#disposed = true
    this.#turn.end()
    this.#desk.cancelAll('执行器关闭，审批作废')
    // 作废的应答先写出去再关 stdin（运行时关 stdin 时也会判拒绝，但显式应答让原因可见）。
    await new Promise(resolve => { setImmediate(resolve) })
    await this.#terminate()
    this.#queue.close()
    this.#reportClosed(true)
  }

  /** 关闭只报一次（F008-CODE-008）：异常退出先报了「保留私有库」，之后的释放不得再按正常释放删库。 */
  #reportClosed(disposed: boolean): void {
    if (this.#closedReported) return
    this.#closedReported = true
    this.#o.onClosed?.({ disposed })
  }

  get #closed(): boolean {
    return this.#exited || this.#disposed
  }

  async #setEffort(effort: string): Promise<void> {
    const refusal = effortRefusal(this.#o.efforts?.(), effort, this.#o.comboRefFor?.(effort))
    if (refusal !== undefined) {
      console.warn(`[orkest-executor-zcode] 拒绝按轮设深度：${refusal.message}`)
      throw refusal
    }
    await this.#o.client.connection.request('session/setThoughtLevel', { sessionId: this.#sessionId, thoughtLevel: effort, persistAsWorkspaceLastUsed: false }, this.#o.timeouts.requestMs)
  }

  async #send(content: string): Promise<void> {
    this.#turn.begin()
    this.#emitStatus('running')
    try {
      const receipt = await this.#o.client.connection.request('session/send', { sessionId: this.#sessionId, content, toolDenylist: mergeDenylist() }, this.#o.timeouts.requestMs) as { accepted?: unknown }
      if (receipt.accepted !== true) throw new Error(`session/send 未被受理：${JSON.stringify(receipt)}`)
    } catch (error) {
      if (this.#closed || !this.#turn.active) return
      const failure = rpcFailureOf(error)
      this.#turn.end()
      this.#emit({ kind: 'error', code: failure.code, message: failure.message })
      this.#emitStatus('idle')
      // 纵深兜底（FR-007）：运行时模型不可用 → 结束进程；#19 不释放会话，下次续派由共享层能力闸换会话。
      if (failure.fatal === true) await this.#terminate()
    }
  }

  async #onEvent(event: ZcodeSessionEvent): Promise<void> {
    if (this.#closed) return
    this.#turn.touch()
    if (event.type === 'permission.resolved') {
      const reason = this.#desk.verifyResolved(event.payload ?? {})
      if (reason !== undefined) this.#failTurn(reason)
    }
    const mapped = this.#mapper.map(event)
    if (mapped.mainModel !== undefined && mapped.mainModel !== this.#model) {
      this.#emit(turnModelEvent({ model: mapped.mainModel }))
      this.#model = mapped.mainModel
    }
    for (const draft of mapped.drafts) if (draft.kind !== 'turn_completed') this.#emit(draft)
    if (mapped.needsInput !== undefined) this.#emit(this.#mapper.declare(mapped.needsInput.callId, mapped.needsInput.name, await fetchToolInput(this.#o.client.connection, this.#sessionId, mapped.needsInput.callId, this.#o.timeouts.inputFetchMs)))
    for (const draft of mapped.afterInput ?? []) this.#emit(draft)
    if (mapped.breach !== undefined) {
      this.#turn.fail(mapped.breach)
      this.#emit({ kind: 'error', code: 'protocol', message: mapped.breach })
      this.#turn.end()
      this.#emitStatus('idle')
      await this.#terminate()
      return
    }
    if (mapped.turnEnd !== undefined && this.#turn.end()) this.#settle(mapped.turnEnd, event, mapped.drafts)
  }

  #settle(end: 'completed' | 'failed', event: ZcodeSessionEvent, drafts: readonly ExecutorEventDraft[]): void {
    const failure = this.#turn.failure
    if (end === 'failed') {
      const classified = turnFailureOf(event.payload ?? {})
      const message = this.#providerHeadersAsked ? `zcode 需要客户端提供 provider 请求头，Orkest 不支持该 provider 形态：${classified.message}` : classified.message
      if (failure === undefined) this.#emit({ kind: 'error', code: this.#providerHeadersAsked ? 'protocol' : classified.code, message })
    } else if (failure === undefined) {
      for (const draft of drafts) if (draft.kind === 'turn_completed') this.#emit(draft)
    } else {
      this.#emit({ kind: 'error', code: 'protocol', message: `本轮按协议错误结算：${failure}` })
    }
    this.#emitStatus('idle')
  }

  /** 本轮判失败：只记原因并发诊断，轮末 `#settle` 发唯一一条 error（F008-CODE-003）。 */
  #failTurn(reason: string): void {
    this.#turn.fail(reason)
    this.#emit({ kind: 'raw', sourceType: 'orkest/turn-failure', payload: { reason } })
  }

  #pendingChanged(): void {
    this.#turn.waitingChanged()
    if (this.#closed) return
    // 审批优先：两类都挂着时报 awaiting_approval，答完审批若提问仍在则转 awaiting_input（spec §5）。
    this.#emitStatus(this.#desk.approvals > 0 ? 'awaiting_approval' : this.#desk.inputs > 0 ? 'awaiting_input' : 'running')
  }

  #idleExpired(): void {
    if (this.#closed || this.#idleKilled) return
    this.#idleKilled = true
    void this.#terminate()
  }

  /** 关 stdin → 宽限 → 经 runner 强杀进程组（含 MCP 子进程）。 */
  async #terminate(): Promise<void> {
    const proc = this.#o.client.process
    if (proc.exited) return
    try { proc.endStdin() } catch { /* 已关闭 */ }
    if (!await settledWithin(proc.exit, this.#o.timeouts.terminateGraceMs)) await proc.terminate().catch(() => undefined)
  }

  async #ready(action: string): Promise<void> {
    this.#requireAlive(action)
    await this.#starting
    this.#requireAlive(action)
    if (this.#failedReason !== undefined || this.#sessionId === undefined) {
      throw new ExecutorServiceError({ code: 'protocol', message: `${this.#o.displayName} 会话未能就绪，无法${action}：${this.#failedReason ?? '会话尚未建立'}` })
    }
  }

  #requireAlive(action: string): void {
    if (this.#exited) throw new ExecutorServiceError({ code: 'process_exit', message: `${this.#o.displayName} 进程已退出${this.#exitReason === undefined ? '' : `（${this.#exitReason}）`}，无法${action}` })
    if (this.#disposed) throw new ExecutorServiceError({ code: 'not_deliverable', message: `${this.#o.displayName} 会话已释放，无法${action}` })
  }

  #onExit(status: string): void {
    if (this.#exited) return
    this.#exited = true
    this.#exitReason = status
    this.#desk.cancelAll('执行器进程已退出，审批作废')
    const inFlight = this.#turn.end()
    if (!this.#disposed) {
      if (this.#idleKilled) this.#emit({ kind: 'error', code: 'process_exit', message: idleTimeoutMessage(this.#o.timeouts.turnIdleMs) })
      else if (inFlight) this.#emit({ kind: 'error', code: 'process_exit', message: processExitMessage(status) })
      else if (this.#starting === undefined || (this.#sessionId === undefined && this.#failedReason === undefined)) this.#emit({ kind: 'error', code: 'process_exit', message: `zcode 进程在启动期间退出（${status}）` })
      this.#emitStatus('exited')
      this.#queue.close()
    }
    this.#reportClosed(this.#disposed)
  }

  #emitStatus(state: ExecutorState): void {
    if (this.#exitStatus === 'exited') return
    if (state === 'exited') this.#exitStatus = state
    const sessionId = this.sessionRef.sessionId
    this.#emit({ kind: 'status', state, ...(sessionId.length > 0 ? { sessionId } : {}) })
  }

  #emit(draft: ExecutorEventDraft): void {
    const at = Date.now()
    this.#queue.push(stampEvent(draft, at, at - this.#acceptedAt))
  }
}
