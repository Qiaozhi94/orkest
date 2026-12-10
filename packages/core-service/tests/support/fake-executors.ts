/**
 * 可控的假 F002 执行器服务（`ctx.orkestExecutors` 的替身）：记录每次调用，可配置可达性、
 * takeover 失败、同步拒绝与能力位，并能向指定会话注入统一事件（带递增 seq）。
 */
import { ExecutorServiceError, acceptedExecution } from '@qiaozhi/orkest-contracts'
import type { ApprovalResponse, CapabilityId, TakeoverOptions, ContinueExecutionRequest, ExecutionAccepted, ExecutorEvent, ExecutorListing, ExecutorService, HostToolRegistration, HostToolsAvailability, RateLimitWindow, RuntimeInfo, SealedRunOutcome, SealedRunRequest, ServiceRejection, StartExecutionRequest, InputAnswer } from '@qiaozhi/orkest-contracts'

import { SessionEventMapper } from '../../../executor-shared/src/mapping.ts'

type Caps = Partial<Record<CapabilityId, boolean>>

/** F016：写进一轮的工具调用（经真实映射器落成 tool/call + tool/result）。 */
export interface FakeToolCall { readonly name: string; readonly input: unknown; readonly output: unknown; readonly status?: 'completed' | 'failed' | 'cancelled' }

/** F052：替身里 dsh 原生不支持严格档的原因（与 `executor-dsh-native` 的声明同文）。 */
export const DSH_NATIVE_STRICT_REASON = '严格档依赖的 hook 插件已被 dsh 挪进 experimental'

export class FakeExecutors implements ExecutorService {
  /** F033：本机工作区里的文件（检视对象为文件路径时，交付读取它算摘要）；替身代表本机，跨「重启」保留。 */
  readonly workspaceFiles = new Map<string, string>()
  /** F012：每次读文件来源时的目录（与调用同序）。 */
  readonly workspaceFileReads: { path: string; workspace: string | undefined }[] = []
  readonly readWorkspaceFile = async (path: string, workspace?: string): Promise<string | undefined> => { this.workspaceFileReads.push({ path, workspace }); return this.workspaceFiles.get(path) }
  readonly calls = {
    start: [] as StartExecutionRequest[],
    continue: [] as ContinueExecutionRequest[],
    steer: [] as { sessionId: string; message: string }[],
    stop: [] as { sessionId: string }[],
    approve: [] as ApprovalResponse[],
    /** F008：每次作答（与调用同序）。 */
    answerInput: [] as InputAnswer[],
    takeover: [] as string[],
    /** F018：每次 takeover 带的 opts（与 `takeover` 同序；不带时记 undefined）。 */
    takeoverOptions: [] as (TakeoverOptions | undefined)[],
    sessionAlive: [] as string[],
    /** 读过哪些会话的日志（F004：in_session 的回答不读正文，DOC-026）。 */
    readSessionEvents: [] as string[],
  }

  private readonly caps = new Map<string, Caps>()
  private readonly alive = new Set<string>()
  private readonly takeoverFails = new Set<string>()
  private readonly takeoverErrors = new Map<string, ExecutorServiceError>()
  private readonly rejectNext = new Map<'start' | 'continue' | 'steer' | 'stop' | 'approve' | 'answerInput' | 'sessionAlive', ServiceRejection['code']>()
  private readonly rejectMessage = new Map<'start' | 'continue' | 'steer' | 'stop' | 'approve' | 'answerInput' | 'sessionAlive', string>()
  // 同一会话可有多个订阅者（绑定 + `executionEvents`）：每个等待者各自登记，注入时全部唤醒（只记一个会让先订阅的永远等下去）。
  private readonly streams = new Map<string, { events: ExecutorEvent[]; wakers: Set<() => void>; seq: number; ended?: number }>()
  private readonly gates = new Map<'start' | 'sessionAlive' | 'approve', Promise<void>>()

  /** 让下一次对应调用挂起，直到返回的放行函数被调用（竞态用例：卡在队列外的那一步；F018：approve 卡住模拟回送前崩溃）。 */
  hold(method: 'start' | 'sessionAlive' | 'approve'): () => void {
    let release!: () => void
    this.gates.set(method, new Promise<void>(resolve => { release = resolve }))
    return () => { this.gates.delete(method); release() }
  }

  /** 已进入但被挂起的调用数（用来确认确实卡在那一步）。 */
  entered = { start: 0, sessionAlive: 0, approve: 0 }

  // ---------------------------------------------------------------- 宿主工具（F005 T030 / T031 的替身）

  /** 当前的服务级登记（F005 的服务层用例据此模拟模型调用宿主工具）。 */
  hostToolRegistration: HostToolRegistration | null = null
  /** 各会话当前进程的宿主工具（用例按需设定；缺省 undefined）。 */
  readonly hostTools = new Map<string, HostToolsAvailability>()
  /** 封闭执行的剧本：缺省按「完成」结束且不调用任何宿主工具。 */
  sealedScript: (request: SealedRunRequest) => Promise<SealedRunOutcome> = async () => ({ ended: 'completed' })
  readonly sealedRuns: SealedRunRequest[] = []

  setHostTools(registration: HostToolRegistration | null): void {
    this.hostToolRegistration = registration
  }

  hostToolsOf(sessionId: string): HostToolsAvailability | undefined {
    return this.hostTools.get(sessionId)
  }

  async runSealed(request: SealedRunRequest): Promise<SealedRunOutcome> {
    this.sealedRuns.push(request)
    return this.sealedScript(request)
  }

  // ---------------------------------------------------------------- 会话日志（dsh session 的替身）

  private readonly logs = new Map<string, unknown[]>()
  private readonly mappers = new Map<string, SessionEventMapper>()
  /** 会话里还开着的那一轮的锚点（execution id）。 */
  private readonly openAnchor = new Map<string, string>()

  /** 受理（start / continue）时写锚点并让这一轮开着——与真实 F002 同口径：受理之后日志里一定有本次的锚点。 */
  private writeAnchor(sessionId: string, executionId: string | undefined): void {
    if (executionId === undefined) return
    this.writeTurn(sessionId, executionId, 'open')
    this.openAnchor.set(sessionId, executionId)
  }

  /** 用 F002 真实映射器往会话日志写一轮：锚点 rpcId = executionId；end 决定这一轮怎么结束。 */
  writeTurn(sessionId: string, executionId: string, end: 'completed' | 'open' | 'stopped' | 'error', text = '', tools: readonly FakeToolCall[] = []): void {
    let m = this.mappers.get(sessionId)
    if (m === undefined) { m = new SessionEventMapper({ sessionId, executorId: 'codex', model: 'x' }); this.mappers.set(sessionId, m) }
    const log = this.logs.get(sessionId) ?? []
    this.logs.set(sessionId, log)
    const push = (evs: readonly { type: string; data: unknown }[]) => { for (const e of evs) log.push({ type: e.type, seq: log.length, time: 0, data: e.data }) }
    const t = { at: 0, elapsedMs: 0 }
    // 受理时已写过本次的锚点且那一轮还开着（真实 F002 T037：先写锚点再投递）→ 接着写，不重复开轮。
    if (this.openAnchor.get(sessionId) !== executionId) push(m.beginTurn('prompt', { rpcId: executionId }))
    this.openAnchor.delete(sessionId)
    if (text !== '') push(m.push({ kind: 'text', delta: text, ...t }))
    for (const [i, c] of tools.entries()) {
      const callId = `call-${executionId}-${String(i)}`
      push(m.push({ kind: 'tool_use', callId, name: c.name, input: c.input, ...t }))
      push(m.push({ kind: 'tool_result', callId, output: c.output, ...(c.status === undefined ? {} : { status: c.status }), ...t }))
    }
    if (end === 'completed') push(m.push({ kind: 'turn_completed', ...t }))
    if (end === 'stopped') push(m.push({ kind: 'status', state: 'stopped', ...t }))
    if (end === 'error') push(m.push({ kind: 'error', code: 'rate_limited', message: '额度', ...t }))
  }

  private readonly unreadable = new Set<string>()
  private sessionAliveError: Error | undefined
  /** 让 sessionAlive 抛一个非分类的普通异常（不是 ExecutorServiceError）。 */
  throwOnSessionAlive(error: Error): void { this.sessionAliveError = error }
  /** 让某会话的日志读取失败（接管照常成功）：模拟一次 I/O 故障。 */
  failLogRead(sessionId: string): void { this.unreadable.add(sessionId) }

  /** 只读读取会话日志（`sessionPersistence.open(id, 'read')` 的替身）；没有日志即「不可读」。 */
  readSessionEvents = async (sessionId: string): Promise<readonly unknown[]> => {
    this.calls.readSessionEvents.push(sessionId)
    if (this.unreadable.has(sessionId)) throw new Error(`session log unreadable: ${sessionId}`)
    const log = this.logs.get(sessionId)
    // F037：与 dsh 0.2.1 jsonl 同口径——会话不存在抛名为 SessionPersistenceNotFoundError 的错误（executor-shared 契约测试锁住上游）。
    if (log === undefined) throw Object.assign(new Error(`session log not found: ${sessionId}`), { name: 'SessionPersistenceNotFoundError' })
    return [...log]
  }

  /** 接管时的补闭合（上游 interruptedTurnClosers）：最后一轮没有 turn/end 就补一条 reason interrupted。 */
  private closeOpenTurn(sessionId: string): void {
    const log = this.logs.get(sessionId) as { type: string; data: { turn?: number } }[] | undefined
    if (log === undefined) return
    let open: number | undefined
    for (const e of log) { if (e.type === 'turn/start') open = e.data.turn; if (e.type === 'turn/end') open = undefined }
    if (open !== undefined) log.push({ type: 'turn/end', seq: log.length, time: 0, data: { turn: open, reason: { kind: 'interrupted' } } } as never)
  }

  setCapabilities(executorId: string, caps: Caps): void { this.caps.set(executorId, { ...this.caps.get(executorId), ...caps }) }
  setAlive(sessionId: string, alive: boolean): void { if (alive) this.alive.add(sessionId); else this.alive.delete(sessionId) }
  failTakeover(sessionId: string): void { this.takeoverFails.add(sessionId) }
  /** F008：接管以指定的结构化错误失败（如 `unsupported`·`resume`：执行器不支持跨进程续接）。 */
  failTakeoverWith(sessionId: string, error: ExecutorServiceError): void { this.takeoverErrors.set(sessionId, error) }
  /** 会话恢复可接管（模拟 CLI 会话重新可达）。 */
  recoverTakeover(sessionId: string): void { this.takeoverFails.delete(sessionId) }
  /** 下一次对应调用同步拒绝（F002 的 ServiceRejection 码）。 */
  reject(method: 'start' | 'continue' | 'steer' | 'stop' | 'approve' | 'answerInput' | 'sessionAlive', code: ServiceRejection['code']): void { this.rejectNext.set(method, code) }
  /** BUG-20261009001：同 {@link reject}，但带指定的原因原文。 */
  rejectWith(method: 'start' | 'continue' | 'steer' | 'stop' | 'approve' | 'answerInput' | 'sessionAlive', code: ServiceRejection['code'], message: string): void { this.rejectNext.set(method, code); this.rejectMessage.set(method, message) }

  /** 向会话注入一条统一事件（自动补 seq）。 */
  emit(sessionId: string, event: ExecutorEvent): void {
    const s = this.stream(sessionId)
    s.seq += 1
    s.events.push({ ...event, seq: s.seq } as ExecutorEvent)
    wakeAll(s)
  }

  private stream(sessionId: string) {
    let s = this.streams.get(sessionId)
    if (s === undefined) { s = { events: [], wakers: new Set(), seq: 0 }; this.streams.set(sessionId, s) }
    return s
  }

  private maybeReject(method: 'start' | 'continue' | 'steer' | 'stop' | 'approve' | 'answerInput' | 'sessionAlive'): void {
    const code = this.rejectNext.get(method)
    if (code === undefined) return
    this.rejectNext.delete(method)
    const message = this.rejectMessage.get(method) ?? `fake ${method} rejected: ${code}`
    this.rejectMessage.delete(method)
    throw new ExecutorServiceError({ code, message })
  }

  private readonly registered = new Set(['codex', 'claude-code', 'zcode'])
  private readonly offline = new Map<string, string>()
  /** 实现了封闭执行入口的执行器（真实 Codex / Claude 都有 openSealed；F007 FR-011）。 */
  readonly sealedExecutors = new Set(['codex', 'claude-code'])

  /** 适配器离线（能力降级 / blocked）：Core 对它的会话只读。 */
  setOffline(executorId: string, reason: string | undefined): void { if (reason === undefined) this.offline.delete(executorId); else this.offline.set(executorId, reason) }
  /** 执行器插件未加载：list() 里没有它。 */
  unregister(executorId: string): void { this.registered.delete(executorId) }
  /** 执行器插件（晚一步）激活并注册。 */
  register(executorId: string): void { this.registered.add(executorId) }

  /** F018：各会话当前存活进程的启动审批档（`sessionLaunchTier` 的替身；没登记 = 进程不在）。 */
  readonly launchTiers = new Map<string, 'strict' | 'standard' | 'auto'>()

  async sessionLaunchTier(sessionId: string): Promise<'strict' | 'standard' | 'auto' | undefined> {
    return this.launchTiers.get(sessionId)
  }

  /** F036：启动接管最终失败的会话 → 原因（`startupClaimFailure` 的替身）。 */
  readonly claimFailures = new Map<string, string>()

  async startupClaimFailure(sessionId: string): Promise<{ readonly reason: string } | undefined> {
    const reason = this.claimFailures.get(sessionId)
    return reason === undefined ? undefined : { reason }
  }

  /** BUG-20261202003：每次 `list()` 的参数（`refreshIds: []` = 只读描述、不探测；缺省 = 全量探测）。 */
  readonly listCalls: ({ readonly refreshIds?: readonly string[] } | undefined)[] = []

  async list(options?: { readonly refreshIds?: readonly string[] }): Promise<readonly ExecutorListing[]> {
    this.listCalls.push(options)
    return [...this.registered].map(id => ({
      // F018 design §5.5：claude-code 的严格档随进程启动下发（与真实适配器的声明一致）
      descriptor: {
        id, displayName: id, protocolFamily: 'codex_app_server', ...(id === 'claude-code' ? { process_bound_tiers: ['strict'] } : {}),
        // F052 FR-011：dsh 原生在 0.2.2 下不支持严格档（与真实适配器的声明一致）
        ...(id === 'dsh-native' ? { unsupported_tiers: ['strict'], unsupported_tier_reasons: { strict: DSH_NATIVE_STRICT_REASON } } : {}),
      } as never,
      capabilities: { executorId: id, state: this.offline.has(id) ? 'offline' : 'online', bits: {} as never, details: [], mismatches: [] },
      sealed: this.sealedExecutors.has(id),
    }) as unknown as ExecutorListing)
  }

  /** 各执行器的额度窗口（F005：额度判定与 not_before 排期用；缺省不报额度）。 */
  readonly rateLimits = new Map<string, readonly RateLimitWindow[]>()

  /** `orkestRuntimes.local()` 的替身：每个已注册适配器的在线状态与离线原因。 */
  async local(): Promise<RuntimeInfo> {
    return {
      runtimeId: 'local', hostname: 'test', kind: 'local', state: 'online', observedAt: 0,
      adapters: [...this.registered].map(id => ({
        executorId: id, runtimeId: 'local', state: this.offline.has(id) ? 'offline' as const : 'online' as const, observedAt: 0,
        ...(this.offline.has(id) ? { reason: this.offline.get(id)! } : {}),
        ...(this.rateLimits.has(id) ? { rateLimits: this.rateLimits.get(id)! } : {}),
      })),
    }
  }
  // 与真实注册表同口径：未注册的执行器读不到任何能力位。
  // 与真实注册表同口径：已注册（已探测）的执行器 11 位都有布尔值（没设的是 false）；未注册的读不到任何能力位。
  async capability(executorId: string, id: CapabilityId): Promise<boolean | undefined> { return this.registered.has(executorId) ? (this.caps.get(executorId)?.[id] ?? false) : undefined }

  async start(request: StartExecutionRequest): Promise<ExecutionAccepted> {
    this.calls.start.push(request)
    this.entered.start += 1
    await this.gates.get('start')
    this.maybeReject('start')
    const sessionId = request.sessionId ?? `${request.executorId}:${request.executionId ?? 'x'}`
    this.alive.add(sessionId)
    this.writeAnchor(sessionId, request.executionId)
    return acceptedExecution(sessionId, request.executionId ?? 'generated')
  }

  /** continue 受理之前触发（模拟「新一轮的事件先于 continue 返回到达」的竞态）；可返回 Promise 以延后受理。 */
  onContinue: ((request: ContinueExecutionRequest) => void | Promise<void>) | undefined

  /** 按给定 seq 注入（重复注入同一 seq = F002 回放重叠）。 */
  emitWithSeq(sessionId: string, event: ExecutorEvent, seq: number): void {
    const s = this.stream(sessionId)
    s.events.push({ ...event, seq } as ExecutorEvent)
    s.seq = Math.max(s.seq, seq)
    wakeAll(s)
  }

  /** 结束某会话当前的事件流订阅（模拟断线；消费方应带 afterSeq 重订阅）。 */
  endStream(sessionId: string): void {
    const s = this.stream(sessionId)
    s.ended = (s.ended ?? 0) + 1
    wakeAll(s)
  }

  readonly subscriptions: { sessionId: string; afterSeq?: number }[] = []

  async continue(request: ContinueExecutionRequest): Promise<ExecutionAccepted> {
    this.calls.continue.push(request)
    this.maybeReject('continue')
    await this.onContinue?.(request)
    this.writeAnchor(request.sessionId, request.executionId)
    return acceptedExecution(request.sessionId, request.executionId ?? 'generated')
  }

  async steer(request: { sessionId: string; message: string }): Promise<void> { this.calls.steer.push(request); this.maybeReject('steer') }
  async stop(request: { sessionId: string }): Promise<void> { this.calls.stop.push(request); this.maybeReject('stop') }
  /** F018 T027：每次 approve 返回的时刻（performance.now()，与 `calls.approve` 同序）。 */
  readonly approveReturnedAt: number[] = []

  async approve(response: ApprovalResponse): Promise<void> {
    this.calls.approve.push(response)
    this.entered.approve += 1
    await this.gates.get('approve')
    this.maybeReject('approve')
    this.approveReturnedAt.push(performance.now())
  }

  async answerInput(answer: InputAnswer): Promise<void> {
    this.calls.answerInput.push(answer)
    this.maybeReject('answerInput')
  }

  async takeover(sessionId: string, opts?: TakeoverOptions): Promise<void> {
    this.calls.takeover.push(sessionId)
    this.calls.takeoverOptions.push(opts)
    const custom = this.takeoverErrors.get(sessionId)
    if (custom !== undefined) throw custom
    if (this.takeoverFails.has(sessionId)) throw new ExecutorServiceError({ code: 'unknown_session', message: `takeover failed: ${sessionId}` })
    this.closeOpenTurn(sessionId)
    this.alive.add(sessionId)
  }

  async sessionAlive(sessionId: string): Promise<boolean> {
    this.calls.sessionAlive.push(sessionId)
    this.entered.sessionAlive += 1
    await this.gates.get('sessionAlive')
    this.maybeReject('sessionAlive')
    if (this.sessionAliveError !== undefined) throw this.sessionAliveError
    return this.alive.has(sessionId)
  }

  events(sessionId: string, options?: { afterSeq?: number }): AsyncIterable<ExecutorEvent> {
    const s = this.stream(sessionId)
    this.subscriptions.push({ sessionId, ...(options?.afterSeq === undefined ? {} : { afterSeq: options.afterSeq }) })
    let index = 0
    const endedAtSubscribe = s.ended ?? 0
    return {
      [Symbol.asyncIterator]: () => ({
        next: async (): Promise<IteratorResult<ExecutorEvent>> => {
          for (;;) {
            if ((s.ended ?? 0) > endedAtSubscribe) return { value: undefined, done: true }
            while (index < s.events.length) {
              const event = s.events[index++]!
              if (options?.afterSeq !== undefined && (event.seq ?? 0) <= options.afterSeq) continue
              return { value: event, done: false }
            }
            await new Promise<void>(resolve => { s.wakers.add(resolve) })
          }
        },
      }),
    }
  }
}

function wakeAll(s: { readonly wakers: Set<() => void> }): void {
  const wakers = [...s.wakers]
  s.wakers.clear()
  for (const wake of wakers) wake()
}

/** 手动推进的定时器：启动窗口到期由测试显式触发。 */
export class ManualTimers {
  private next = 1
  private readonly pending = new Map<number, { fn: () => void; ms: number }>()

  setTimeout = (fn: () => void, ms: number): number => { const id = this.next++; this.pending.set(id, { fn, ms }); return id }
  clearTimeout = (id: number): void => { this.pending.delete(id) }
  get size(): number { return this.pending.size }
  /** 当前布置着的各定时器时长（F033 T052：断言「60 秒后重布」）。 */
  delays(): number[] { return [...this.pending.values()].map(t => t.ms) }

  /** 触发全部已到期（这里即全部）的定时器。 */
  fireAll(): void {
    const due = [...this.pending.entries()]
    this.pending.clear()
    for (const [, t] of due) t.fn()
  }
}
