/**
 * 一个 codex 执行会话：协议连接 + 控制面 + 统一事件流（T016 / T017 / T018）。
 *
 * 状态机（每个状态都发 `status` 事件，遥测依赖它）：
 *
 * ```text
 * starting  进程拉起
 * ready     initialize + initialized 握手完成
 * running   turn/started（或 turn/start 受理）
 * awaiting_approval  收到服务端审批 / 提问请求
 * idle | stopped      turn/completed（interrupted 系 → stopped）
 * exited    进程退出（迭代随之结束）
 * ```
 *
 * 三条不变量：
 * `open()` 返回即受理；`steer` 无队列；事件以本次受理时刻打点。
 */

import { DEFAULT_APPROVAL_TIER, SEALED_VIOLATION_CODE, executorFailure, stampEvent } from '@qiaozhi/orkest-contracts'
import type { ApprovalResponse, ExecutorEvent, ExecutorEventDraft, ExecutorState, HostToolSpec, HostToolVerdict, SessionRef } from '@qiaozhi/orkest-contracts'
import type { ManagedProcess } from '@qiaozhi/orkest-runner-local'

import { approvalResultFor, classifyServerRequest, CodexEventMapper, MCP_ELICITATION_METHOD } from './mapping.ts'
import { codexError, serviceError, toServiceError } from './errors.ts'
import { EventChannel } from './event-channel.ts'
import { turnInterruptParams, turnSteerParams } from './frames.ts'
import { hostToolResponse } from './host-tool-bridge.ts'
import { sealedItemViolation } from './sealed-setup.ts'
import { beginSealedSession, beginSession, type BeginPorts } from './session-begin.ts'
import { interruptTurn } from './interrupt.ts'
import { STOP_ESCALATION_MS, StopEscalation } from './stop-escalation.ts'
import { asRecord, textOf } from './json.ts'
import { CodexConnection, CODEX_TIMEOUTS } from './protocol.ts'
import { resumeThread, startThread, startTurn, type ThreadEvidence } from './thread.ts'
import type { CodexSessionDeps } from './session-deps.ts'
import type { AdapterHostToolCall, AdapterOpenInput, AdapterSealedOpenInput, CodexTurnOverrides, ExecutorSession } from './types.ts'

export type { CodexSessionDeps } from './session-deps.ts'
/** 一个由本适配器驱动的 codex 会话。 */
export class CodexSession implements ExecutorSession {
  readonly executorId: string
  readonly checkCodexAccount?: () => Promise<'ready' | 'restart'>
  readonly #deps: CodexSessionDeps
  readonly #channel = new EventChannel<ExecutorEvent>()
  readonly #mapper: CodexEventMapper
  readonly #connection: CodexConnection
  readonly #pending = new Map<string, { rpcId: number | string; method: string; params: unknown }>()
  #acceptedAt: number
  #threadId: string | undefined
  #model: string | undefined
  #effort: string | undefined
  #inFlight = 0
  /** 本进程声明了哪些宿主工具（F005 T005）；`thread/resume` 拉起声明不了 → undefined。 */
  #hostToolsDeclared: readonly string[] | undefined
  #onHostToolCall: ((call: AdapterHostToolCall) => Promise<HostToolVerdict>) | undefined
  /** 封闭形态已判越界（只报一次）。 */
  #violated = false
  #disposed = false
  #exitEmitted = false
  #resolveExitDone: () => void = () => undefined
  readonly #exitDone: Promise<void>
  readonly #stopEscalation: StopEscalation

  /** @param deps - 运行时、CLI 路径、工作区与执行组合（模型 / 深度由调用方显式给定）。 */
  constructor(deps: CodexSessionDeps) {
    this.#deps = deps
    this.executorId = deps.executorId
    this.#acceptedAt = deps.acceptedAt
    this.#model = deps.model
    this.#effort = deps.effort
    this.#mapper = new CodexEventMapper(() => this.#threadId)
    this.#exitDone = new Promise(resolve => { this.#resolveExitDone = resolve })
    this.#stopEscalation = new StopEscalation(deps.stopEscalationMs ?? STOP_ESCALATION_MS, (turnId, ms) => {
      if (this.#disposed || this.#exitEmitted || this.#mapper.activeTurnId !== turnId) return
      // 先 stopped 后 error：停止是用户意图，不能记成故障；dispose 让退出不再另报 process_exit。
      this.#emit(this.#status('stopped'))
      this.#emit({ kind: 'error', code: 'process_exit', message: `codex 在 interrupt 之后 ${String(ms)}ms 内未结束轮次 ${turnId}：已结束进程` })
      void this.dispose()
    })
    const spawned: ManagedProcess = deps.runner.spawn(deps.privateLaunch?.spec ?? {
      argv: [deps.cliPath, 'app-server', '--listen', 'stdio://'],
      cwd: deps.workspace,
      ...(deps.env === undefined ? {} : { env: deps.env }),
    })
    this.#connection = new CodexConnection({
      process: spawned,
      hooks: {
        onNotification: (method, params) => {
          if (method === 'account/updated') deps.onAccountChanged?.()
          if (deps.sealed === true) this.#guardSealedItem(method, params)
          this.#emitAll(this.#mapper.notification(method, params))
        },
        onServerRequest: (id, method, params) => { this.#handleServerRequest(id, method, params) },
        onUnparsed: line => { this.#emit({ kind: 'raw', sourceType: 'unparsed', payload: line.slice(0, 500) }) },
        onExit: (code, error) => { this.#handleExit(code, error) },
      },
    })
    if (deps.checkAccount !== undefined) this.checkCodexAccount = () => deps.checkAccount!(this.#connection)
    this.#connection.start()
    // 「进程拉起后立刻」发 starting：这是首响分段 spawn→ready 的起点。
    this.#emit(this.#status('starting'))
  }

  get sessionRef(): SessionRef {
    return { executorId: this.executorId, sessionId: this.#threadId ?? '' }
  }

  get events(): AsyncIterable<ExecutorEvent> {
    return this.#channel
  }

  get hostToolsDeclared(): readonly string[] | undefined {
    return this.#hostToolsDeclared
  }

  /** 追加诊断成员（见 `types.ts`）：在途投递数。恒为 0 说明没有内部待发队列。 */
  get inFlightDeliveries(): number {
    return this.#inFlight
  }

  /** 第三层：运行时 item 白名单。越界 → 报 `SEALED_VIOLATION_CODE` 并 `turn/interrupt`（只报一次）。 */
  #guardSealedItem(method: string, params: unknown): void {
    const type = this.#violated ? undefined : sealedItemViolation(method, params)
    if (type === undefined) return
    this.#violated = true
    this.#emit({ kind: 'error', code: SEALED_VIOLATION_CODE, message: `codex 封闭形态出现白名单外 item：${type}，已中断本轮` })
    const turnId = this.#mapper.activeTurnId ?? textOf(asRecord(params).turnId)
    if (turnId === undefined || this.#threadId === undefined) return
    void this.#connection.request('turn/interrupt', turnInterruptParams({ threadId: this.#threadId, turnId }), CODEX_TIMEOUTS.interruptMs).catch(() => undefined)
  }

  /** 握手 → 起会话 / 续接 →（非接管路径）跑第一轮（见 `session-begin.ts`）。 */
  begin(input: AdapterOpenInput): Promise<void> {
    return beginSession(this.#ports(), input)
  }

  /** 封闭形态（F005 T007）：见 `session-begin.ts` / `sealed-setup.ts`。 */
  beginSealed(input: AdapterSealedOpenInput, installDir: string): Promise<void> {
    return beginSealedSession(this.#ports(), input, installDir)
  }

  #ports(): BeginPorts {
    return {
      connection: this.#connection,
      workspace: this.#deps.workspace,
      model: this.#model,
      ...(this.#deps.privateLaunch === undefined ? {} : { account: { home: this.#deps.privateLaunch.home, executorId: this.executorId } }),
      emit: draft => { this.#emit(draft) },
      ready: () => { this.#emit(this.#status('ready')) },
      disposed: () => this.#disposed,
      thread: (resume, input, tools) => this.#thread(resume, input, tools),
      threadStarted: (threadId, evidence) => {
        this.#threadId = threadId
        if (evidence !== undefined) this.#deps.onThreadStarted?.(evidence)
      },
      hostTools: (declared, handler) => { this.#hostToolsDeclared = declared; this.#onHostToolCall = handler },
      startTurn: (prompt, approvalTier) => this.#startTurn(prompt, approvalTier === undefined ? undefined : { approvalTier }),
      dispose: () => this.dispose(),
    }
  }

  /** 引导追加：不可投递立即结构化拒绝，**不进任何队列**。 */
  async steer(message: string): Promise<void> {
    if (this.#disposed) throw codexError('process_exit', 'codex 会话已释放：引导追加无处投递')
    const expectedTurnId = this.#mapper.activeTurnId
    if (expectedTurnId === undefined) {
      throw serviceError(
        'not_deliverable',
        `${this.executorId} 当前没有在飞轮次：codex 只有 turn/steer（必须带 expectedTurnId），app-server 没有入队方法；消息未被接受，也未进入任何队列`,
      )
    }
    this.#inFlight += 1
    try {
      await this.#request('turn/steer', turnSteerParams({ threadId: this.#threadId ?? '', expectedTurnId, text: message }))
    } finally {
      this.#inFlight -= 1
    }
  }

  /**
   * 停止当前轮：`turn/interrupt`，随后事件流给出停止终态。
   *
   * 「轮次尚未就绪」的竞态与重试判据见 `interrupt.ts`；interrupt 之前就起算升级时限，它挂住也同样兜底。
   */
  async stop(): Promise<void> {
    const turnId = this.#mapper.activeTurnId
    if (turnId === undefined) {
      throw serviceError('not_deliverable', `${this.executorId} 当前没有在飞轮次：turn/interrupt 需要 turnId（没有可停的轮次）`)
    }
    const params = turnInterruptParams({ threadId: this.#threadId ?? '', turnId })
    this.#stopEscalation.arm(turnId)
    await interruptTurn({
      interrupt: async () => { await this.#request('turn/interrupt', params, CODEX_TIMEOUTS.interruptMs) },
      activeTurnId: () => this.#mapper.activeTurnId,
      disposed: () => this.#disposed,
      now: () => this.#deps.now(),
      executorId: this.executorId,
    }, turnId)
  }

  /** 回送审批决定；未知 `requestId` 结构化拒绝。 */
  async approve(response: ApprovalResponse): Promise<void> {
    const pending = this.#pending.get(response.requestId)
    if (pending === undefined) {
      throw serviceError('not_deliverable', `没有待应答的 codex 请求：${response.requestId}（可能已应答、已超时或进程已退出）`)
    }
    this.#pending.delete(response.requestId)
    this.#connection.respond(pending.rpcId, approvalResultFor(pending.method, pending.params, response))
    // 审批阻塞解除才回到 running：还有并行待答时不报，否则界面把仍在等的卡判成已应答（F018-CODE-004）
    if (this.#pending.size === 0) this.#emit(this.#status('running'))
  }

  /**
   * 同一会话再起一轮（受理 0 点随本轮重置）。
   * @param prompt - 本轮提示。
   * @param overrides - 按轮覆盖的模型 / 深度（codex 的 `turn/start` 原生支持；
   *   不传时沿用会话默认值）。静默忽略它会让「换了模型」变成假象（检视 F002-CODE-004）。
   *   `approvalTier` 是本轮档位（F018），不传按 `standard`，随本轮 `turn/start` 下发、下一轮即生效。
   */
  async continue(prompt: string, overrides?: CodexTurnOverrides): Promise<void> {
    this.#acceptedAt = this.#deps.now()
    await this.#startTurn(prompt, overrides)
  }

  recycle(): Promise<void> { return this.dispose() } // F014：回收空闲进程——dispose 本就不报失败、以 exited 收尾
  /** 释放进程与协议连接（幂等）；事件流以 `status: exited` 收尾。 */
  async dispose(): Promise<void> {
    if (this.#disposed) return
    this.#disposed = true
    this.#pending.clear()
    await this.#connection.close()
    await this.#exitDone
    this.#channel.close()
    this.#deps.onClosed?.()
  }

  /** 协议请求的边界：失败必须以结构化 code 出边界（`process_exit` / `protocol`）。 */
  async #request(method: string, params: unknown, timeoutMs?: number): Promise<unknown> {
    try {
      return await this.#connection.request(method, params, timeoutMs)
    } catch (error) {
      throw toServiceError(error)
    }
  }

  /** 应答 `item/tool/call`：参数交给回调、判定按 spike 实测形状回给 CLI；必须应答，否则 CLI 侧悬挂。 */
  async #answerHostTool(id: number | string, params: unknown): Promise<void> {
    const response = await hostToolResponse(this.#onHostToolCall, params)
    if (!this.#disposed) this.#connection.respond(id, response)
  }

  #thread(resume: boolean, input: AdapterOpenInput, dynamicTools?: readonly HostToolSpec[]): Promise<ThreadEvidence> {
    const defaults = { cwd: this.#deps.workspace, model: this.#model, sandbox: this.#deps.sandbox }
    return resume ? resumeThread(this.#connection, input, defaults) : startThread(this.#connection, input, defaults, dynamicTools)
  }

  async #startTurn(prompt: string, overrides?: CodexTurnOverrides): Promise<void> {
    if (this.#disposed) throw codexError('process_exit', 'codex 会话已释放：无法起新一轮')
    const active = this.#mapper.activeTurnId
    if (active !== undefined) {
      throw serviceError(
        'session_busy',
        `${this.executorId} 已有在飞轮次 ${active}：一个会话同一时刻只允许一个在飞轮次（重复 start 不得起第二个轮次）`,
      )
    }
    if (this.#threadId === undefined) throw codexError('protocol', 'codex turn/start: 尚未 thread/start')
    try {
      const model = overrides?.model ?? this.#model
      const effort = overrides?.effort ?? this.#effort
      const turnId = await startTurn(this.#connection, {
        threadId: this.#threadId,
        prompt,
        ...(model === undefined ? {} : { model }),
        ...(effort === undefined ? {} : { effort }),
        // 普通成员每轮都按本轮档位下发（F018）；封闭形态不带：thread 已固定 never。
        approvalTier: this.#deps.sealed === true ? null : overrides?.approvalTier ?? DEFAULT_APPROVAL_TIER,
      })
      // `turn/started` 通知可能先到；noteTurnStart 幂等，且不会复活已结束的轮次。
      this.#mapper.noteTurnStart(turnId)
    } catch (error) {
      throw toServiceError(error)
    }
  }

  #handleServerRequest(id: number | string, method: string, params: unknown): void {
    const requestId = String(id)
    const kind = classifyServerRequest(method)
    if (kind === 'host_tool') {
      void this.#answerHostTool(id, params)
      return
    }
    if (kind === 'approval') {
      this.#pending.set(requestId, { rpcId: id, method, params })
      this.#emit(this.#status('awaiting_approval'))
      this.#emitAll(this.#mapper.serverRequest(requestId, method, params))
      return
    }
    if (kind === 'input') {
      // agent 提问会**阻塞 CLI**，而 v0.1 的服务契约里没有「作答」入口
      // （`ApprovalResponse` 只有 allow/deny）。所以：事件照常转交（用户看得见它问了
      // 什么），原生请求**立即显式应答**，让轮次继续——发一个谁也结算不了的请求，
      // 结果就是轮次永久挂起（检视 F002-CODE-011）。作答入口随契约扩展在后续 Feature 落地。
      this.#emitAll(this.#mapper.serverRequest(requestId, method, params))
      this.#connection.respond(id, approvalResultFor(method, params, { requestId, decision: 'deny' }))
      return
    }
    // 其余服务端请求：必须应答，否则 CLI 侧悬挂。MCP elicitation 以 decline 明确拒绝（v0.1 不转交）。
    this.#emit({ kind: 'raw', sourceType: `serverRequest/${method}`, payload: { id, params } })
    if (kind === 'elicitation') {
      this.#connection.respond(id, approvalResultFor(MCP_ELICITATION_METHOD, params, { requestId, decision: 'deny' }))
      return
    }
    this.#connection.respondError(id, -32601, `orkest-executor-codex 不支持的服务端请求：${method}`)
  }

  #handleExit(code: number | null, error?: unknown): void {
    if (this.#exitEmitted) return
    this.#exitEmitted = true
    this.#stopEscalation.disarm()
    this.#pending.clear()
    if (!this.#disposed) {
      // 被外部杀死 / 意外退出：映射成稳定分类（`process_exit`），并且把 stderr 尾巴留给诊断。
      const failure = executorFailure(
        error ?? {
          class: 'process_exit',
          message: `codex app-server 意外退出（exit code ${String(code)}）${this.#connection.stderrTail.length > 0 ? `；stderr：${this.#connection.stderrTail}` : ''}`,
        },
      )
      this.#emit({ kind: 'error', code: failure.class, message: failure.message })
    }
    this.#emit(this.#status('exited'))
    this.#channel.close()
    this.#resolveExitDone()
    this.#deps.onClosed?.()
  }

  #status(state: ExecutorState): ExecutorEventDraft {
    return { kind: 'status', state, ...(this.#threadId === undefined ? {} : { sessionId: this.#threadId }) }
  }

  #emitAll(drafts: readonly ExecutorEventDraft[]): void {
    // 轮次结束（含停止）：未答请求退出待答，否则一直计数、下一轮答完也不报 running（F018-CODE-008）
    for (const draft of drafts) { if (draft.kind === 'turn_completed') this.#pending.clear(); this.#emit(draft) }
  }

  #emit(draft: ExecutorEventDraft): void {
    const at = this.#deps.now()
    this.#channel.push(stampEvent(draft, at, Math.max(0, at - this.#acceptedAt)))
  }
}
