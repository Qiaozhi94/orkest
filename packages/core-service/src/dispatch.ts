/**
 * T016 — `orkestDispatch`：Dispatch 与 ExecutionRef 的唯一写 owner，启动执行的唯一入口（spec IR-003）。
 *
 * - 启动对账完成前（`markReady()` 之前）拒绝 send / 撤销，统一返回 `not_ready`（design §5）。
 * - `send` 是 UI 唯一的发送动作（FR-003），细节见 `send.ts`；启动窗口到期后的交付见 `delivery.ts`。
 * - 撤销与状态转移类接口天然幂等：目标已不在可转移状态时返回当前状态（IR-005）。
 */
import type { HostToolRegistration } from '@qiaozhi/orkest-contracts'
import { dispatchStartOperationIdOf, transitionDispatch } from '@qiaozhi/orkest-core-domain'
import type { Dispatch, ExecutionRef, Room, WorkMode } from '@qiaozhi/orkest-core-domain'

import { ApprovalBatches } from './approval-batch.ts'
import { pendingSourcesOf, type PendingSources } from './action-inbox.ts'
import { CapabilityEntries } from './capability-entries.ts'
import { approvalCardInfoOf, type ApprovalCardInfo, type ApprovalCardInfoInput } from './approval-card-info.ts'
import { approvalSettlementOf, type ApprovalSettlement, type ApprovalSettlementInput } from './approval-settlement.ts'
import { ApprovalLedger } from './approval-ledger.ts'
import { InputLedger, answerInput, type AnswerInputInput, type InputAnswerResult } from './input-answer.ts'
import type { AnswerApprovalInput, ApprovalBatchInput, ApprovalBatchPreview, ApprovalBatchResult, ApprovalBatchScope } from './approval-types.ts'
import { AvailabilityCache } from './availability.ts'
import { ExecutionBinding } from './binding.ts'
import { abandonExecution, acknowledgeFailure, answerApproval, stopDispatch } from './control.ts'
import { reconcileOnStart } from './reconcile.ts'
import { rebuildFromLog, recoverExecution } from './recovery.ts'
import { deliver } from './delivery.ts'
import type { ApprovalAnswer, DispatchDeps, ReconcileSummary, Rejection, SendInput, SendResult, Timers } from './dispatch-types.ts'
import { DispatchHooks, type DispatchListener } from './hooks.ts'
import { SerialQueue } from './queue.ts'
import { closeRecommendation, proposeRecommendation, recordScheduleCheck, startProposed, type ConfirmInput, type ProposeInput } from './recommendation.ts'
import { expireMissed, terminalsToReplay } from './replay.ts'
import { notReady, reject } from './rejection.ts'
import { previewContext, type ContextPreview, type PreviewInput } from './preview.ts'
import { precheckSend, sendInQueue } from './send.ts'
import { applySummaryOutcome, cancelRotationInQueue, rotateInQueue, type CancelRotationInput, type RotateInput } from './session-rotation.ts'
import { endUndelivered } from './undelivered.ts'
import { scanStale } from './staleness-scan.ts'
import { START_WINDOW_MS, STALENESS_SCAN_MS, realTimers } from './timers.ts'

export class DispatchService {
  private readonly deps: DispatchDeps
  private readonly queue = new SerialQueue()
  private readonly windows = new Map<string, unknown>()
  private scanTimer: unknown
  private closed = false
  private readonly inFlight = new Set<Promise<void>>()
  private ready = false
  private readonly binding: ExecutionBinding // 执行绑定：交付完成后接上事件流（T017）；与交付共用同一个串行队列
  private readonly ledger = new ApprovalLedger() // F018：逐请求的待答账本（绑定登记、应答原语移除）；批量快照见 batches
  private readonly inputs = new InputLedger() // F008：待作答账本（事件绑定登记、作答入口移除）
  private readonly batches: ApprovalBatches
  readonly pending: PendingSources = pendingSourcesOf(() => this.batches.current(), { approvals: this.ledger, inputs: this.inputs }) // F044 IR-001：收件箱只读两本待答账本（审批与批量预览同一读取）

  /** F005：派工终态 / 提交钩子（design §4、DQ-023）。 */
  private readonly hooks: DispatchHooks

  /** 执行器可用性（CODE-005）：未加载实时判定，离线读最近一次探测结论。 */
  readonly availability: AvailabilityCache

  /** F005：服务级登记的宿主工具名（`registerHostTools` 写入；新建会话的 host_tools_requested 取它）。 */
  private hostToolNames: readonly string[] | undefined

  /** F016：能力入口（capability-entries.ts；只经 orkestCapabilityApi 对插件开放）。 */
  readonly capability: CapabilityEntries
  /** F011：生命周期操作的临界段（准入 / 闸挂起 / 复查）与派工共用串行队列；复查读待答审批数。 */
  readonly lifecycleHost = { inQueue: <T>(task: () => Promise<T>): Promise<T> => this.queue.run(task), pendingApprovals: (executionId: string): number => this.ledger.size(executionId) }

  constructor(deps: DispatchDeps) {
    this.availability = new AvailabilityCache({
      executors: deps.executors, ...(deps.runtimes === undefined ? {} : { runtimes: deps.runtimes }),
      ...(deps.availabilityTtlMs === undefined ? {} : { ttlMs: deps.availabilityTtlMs }),
    })
    this.hooks = deps.hooks ?? new DispatchHooks()
    this.hooks.onTerminal(d => applySummaryOutcome(deps, d)) // F014：摘要结算写换会话请求（通知前崩溃由启动对账补）
    const withHooks = { ...deps, hooks: this.hooks, hostToolNames: deps.hostToolNames ?? (() => this.hostToolNames) }
    const withAvailability = deps.availability === undefined ? { ...withHooks, availability: this.availability } : withHooks
    // replay-gap 的缺省重建（CODE-012）：生产装配不注入 rebuild 时按锚点读日志重建，不再静默跳过。
    this.deps = withAvailability.rebuild === undefined
      ? { ...withAvailability, rebuild: (executionId: string) => rebuildFromLog(this.deps, executionId) }
      : withAvailability
    this.binding = new ExecutionBinding(this.deps, this.queue, this.ledger, this.inputs)
    this.batches = new ApprovalBatches(this.deps, this.queue, this.ledger)
    this.capability = new CapabilityEntries({ deps: this.deps, queue: this.queue, hooks: this.hooks, ready: () => this.ready, propose: input => this.propose(input) })
  }

  /** 立即重新探测执行器可用性（界面打开 Room / @ 选择时由装配层顺带更新；测试与运维可显式调用）。 */
  refreshAvailability(): Promise<void> {
    return this.availability.refresh()
  }

  /** 卸载 / 收尾：停事件流订阅、关钩子（F033：排队通知丢弃），并清掉未到期的启动窗口——否则它们会在存储关闭后触发交付。 */
  close(): void {
    this.closed = true
    this.hooks.close()
    if (this.scanTimer !== undefined) this.timers().clearTimeout(this.scanTimer)
    this.binding.close()
    for (const id of this.windows.keys()) this.closeWindow(id)
  }

  /** 启动对账是否已跑完（宿主工具受理据此拒绝对账期间的调用）。 */
  get isReady(): boolean {
    return this.ready
  }

  /**
   * F005：在执行器服务上登记宿主工具（服务级，一次；`null` 清除）。必须在 `start()` 之前调用——
   * 重启对账经 takeover 拉起的进程也要带上工具（DOC-083；装配顺序由 T021 断言）。
   */
  registerHostTools(registration: HostToolRegistration | null): void {
    this.hostToolNames = registration?.specs.map(s => s.name)
    this.deps.executors.setHostTools(registration)
  }

  /** 启动对账跑完后调用；此前的请求一律 `not_ready`。 */
  markReady(): void {
    this.ready = true
    this.hooks.markReady()
  }

  // ------------------------------------------------ F005：推荐派工与钩子（包内入口，不对 UI 公开；design §4、IR-006）

  /** 任一派工进入 settled / failed / cancelled 时通知（驱动落推荐、退化、仲裁）；proposed → cancelled 不通知。 */
  onTerminal(listener: DispatchListener): () => void {
    return this.hooks.onTerminal(listener)
  }

  /** 任一派工进入 submitted 时通知（驱动同 Task / Room 的推荐过期）。 */
  onSubmitted(listener: DispatchListener): () => void {
    return this.hooks.onSubmitted(listener)
  }

  /** 落一条推荐派工（proposed）；确定性 id，命中已有记录原样返回。 */
  async propose(input: ProposeInput): Promise<Dispatch | Rejection> {
    if (!this.ready) return notReady()
    return this.queue.run(() => proposeRecommendation(this.deps, input))
  }

  /** 确认（原样 / 修改后）：proposed → pending_start，复用 F003 的启动窗口与交付。前提校验由调用方先做。 */
  async startProposed(dispatchId: string, input: ConfirmInput): Promise<Dispatch | Rejection> {
    if (!this.ready) return notReady()
    return this.queue.run(() => startProposed(this.deps, dispatchId, input, d => { this.openWindow(d) }))
  }

  /** 排期到点检查的结果落回派工（schedule_check / 顺延）；派工已不是 proposed 或 not_before 已变则不写、返回 undefined。 */
  async recordScheduleCheck(dispatchId: string, check: Parameters<typeof recordScheduleCheck>[2]): Promise<Dispatch | undefined> {
    return this.queue.run(() => recordScheduleCheck(this.deps, dispatchId, check))
  }

  /** 拒绝 / 过期：cancelled + recommendation_outcome，幂等。 */
  async closeRecommendation(dispatchId: string, action: 'reject' | 'expire'): Promise<Dispatch | Rejection> {
    if (!this.ready) return notReady()
    return this.queue.run(() => closeRecommendation(this.deps, dispatchId, action))
  }

  /**
   * 就绪后的补发扫描（DQ-023）：补做应过期的推荐、对作用域尚未推进的终态派工重跑 onTerminal。
   * 独立入口、**不放进 start()**——start 在装配早期调用，那时监听器还没注册；由装配层在注册监听器之后调用（DOC-073）。
   */
  async replayHooks(): Promise<{ readonly expired: number; readonly replayed: number }> {
    if (!this.ready) return { expired: 0, replayed: 0 }
    return this.queue.run(async () => {
      const expired = await expireMissed(this.deps)
      const terminals = terminalsToReplay(this.deps)
      for (const d of terminals) this.hooks.replayTerminal(d)
      return { expired, replayed: terminals.length }
    })
  }

  async send(input: SendInput): Promise<SendResult> {
    if (!this.ready) return notReady()
    // F033 T042：带推荐关联 = 确认那条推荐（协调服务装配后挂上；确认本身会进本服务的串行队列）。
    if (input.recommendationId !== undefined) {
      const confirmer = this.recommendationConfirmer
      return confirmer === undefined ? reject('not_ready', '协调服务未就绪：暂时不能按推荐发送') : confirmer(input)
    }
    return this.queue.run(() => sendInQueue(this.deps, input, d => { this.openWindow(d) }))
  }

  /** F014 FR-016：发起带摘要换会话（建摘要派工，走普通启动窗口）。 */
  rotateMemberSession(input: RotateInput) { return this.queue.run(() => rotateInQueue(this.deps, input, d => { this.openWindow(d) })) }
  cancelSessionRotation(input: CancelRotationInput) { return this.queue.run(() => cancelRotationInQueue(this.deps, input)) }

  /** F033 FR-006：新建任务的只判不写预检（见 `precheckSend`）；就绪前 `not_ready`。 */
  async precheckSend(input: SendInput & { readonly mode: WorkMode; readonly draftRoom?: Room }): Promise<Rejection | undefined> {
    if (!this.ready) return notReady()
    return precheckSend(this.deps, input)
  }

  /** F033 T042：按推荐发送的处理者（startDispatch 装配协调服务后挂上，收尾时清掉）。 */
  private recommendationConfirmer: ((input: SendInput) => Promise<SendResult>) | undefined

  setRecommendationConfirmer(confirmer: ((input: SendInput) => Promise<SendResult>) | undefined): void {
    this.recommendationConfirmer = confirmer
  }

  /**
   * F004 T032：只读的装配预览（派工弹窗的「会给它什么」与缺项预检）。不进串行队列、不写记录、不调执行器；
   * 与交付调用同一个装配函数，来源与缺项一致，rendered / in_session 以交付为准（spec IR-004）。
   */
  async previewContext(input: PreviewInput): Promise<ContextPreview | Rejection> {
    if (!this.ready) return notReady()
    return previewContext(this.deps, input)
  }

  async cancelPendingStart(dispatchId: string): Promise<Dispatch | Rejection> {
    if (!this.ready) return notReady()
    return this.queue.run(async () => {
      const { store, operations, now } = this.deps
      const d = store.get('dispatches', dispatchId)
      if (d === undefined) return reject('dispatch_not_found', `派工不存在：${dispatchId}`)
      const opId = dispatchStartOperationIdOf(dispatchId)
      // 已进入 handing_off（即将或已经交给执行器）→ 不可撤销，返回当前状态。
      if (operations.get(opId)?.phase === 'handing_off') return d
      if (!transitionDispatch(d, { type: 'cancel' }).ok) return d
      const cancelled = await endUndelivered(this.deps, d, { type: 'cancel' })
      await operations.settle(opId, 'cancelled', now())
      this.closeWindow(dispatchId)
      return cancelled
    })
  }

  /** 停止当前轮（T018）：先落 stop operation 再调 F002；能力位 false 时拒绝并写明原因。 */
  async stop(dispatchId: string): Promise<Dispatch | Rejection> {
    if (!this.ready) return notReady()
    return stopDispatch(this.deps, this.queue, dispatchId)
  }

  /** 放弃 unknown 的执行：Dispatch → failed(unreachable)（spec §5）。 */
  async abandon(executionId: string): Promise<Dispatch | Rejection> {
    if (!this.ready) return notReady()
    return abandonExecution(this.deps, this.queue, executionId)
  }

  /** F033 FR-018：确认已知悉一次失败（不改写 failed 与失败码，派生时按已结束计）。 */
  async acknowledgeFailure(dispatchId: string): Promise<Dispatch | Rejection> {
    if (!this.ready) return notReady()
    return acknowledgeFailure(this.deps, this.queue, dispatchId)
  }

  /** Room 内单次审批应答（T035；F018 FR-005）：目标执行显式给出，可带动作；幂等键 (execution_id, requestId)，只回送一次。 */
  async answerApproval(input: AnswerApprovalInput): Promise<ApprovalAnswer | Rejection> {
    if (!this.ready) return notReady()
    return answerApproval(this.deps, this.queue, this.ledger, input)
  }

  /** F008 IR-004：Room 内对提问作答 / 跳过；目标执行显式给出；幂等键 (execution_id, requestId)，只回送一次。 */
  async answerInput(input: AnswerInputInput): Promise<InputAnswerResult | Rejection> {
    if (!this.ready) return notReady()
    return answerInput(this.deps, this.queue, this.inputs, input)
  }

  /** F018 T029：单张审批卡的只读信息；在队列里读，判定做完才轮到它（与事件绑定同队列）。 */
  async approvalCardInfo(input: ApprovalCardInfoInput): Promise<ApprovalCardInfo | Rejection> {
    if (!this.ready) return notReady()
    return this.queue.run(() => approvalCardInfoOf(this.deps, this.ledger, input))
  }

  /** BUG-20261007002：一条审批请求的结算事实（决定、依据、是否 Core 自动应答）；只读应答记录。 */
  approvalSettlement(input: ApprovalSettlementInput): ApprovalSettlement | Rejection {
    if (!this.ready) return notReady()
    return approvalSettlementOf(this.deps, input)
  }

  /** F018 FR-006：批量预览——服务端快照当前待答项（当前 Room 或全部任务），token 绑定这份清单。 */
  async previewApprovalBatch(scope: ApprovalBatchScope): Promise<ApprovalBatchPreview | Rejection> {
    if (!this.ready) return notReady()
    return this.batches.preview(scope)
  }

  /** F018 FR-006：批量应答——只处理该 token 快照的子集，逐项校验、逐项回显。 */
  async answerApprovalsBatch(input: ApprovalBatchInput): Promise<ApprovalBatchResult | Rejection> {
    if (!this.ready) return notReady()
    return this.batches.answer(input)
  }

  /** 启动：跑完对账（design §5 写序 × 崩溃点表）才受理请求；对账期间一律 not_ready。 */
  async start(): Promise<ReconcileSummary> {
    // 预热可用性结论（队列外）：启动后的第一次发送不必等真实探测。
    await this.availability.refresh().catch(() => undefined)
    const summary = await this.queue.run(() => reconcileOnStart(this.deps))
    this.markReady()
    this.startStalenessScan()
    return summary
  }

  /** unknown 态的重新探测（IR-005）：可达 → 按锚点轮次落终态并结算；仍不可达 → 保持 unknown。其余状态返回当前记录。 */
  async reprobe(executionId: string): Promise<ExecutionRef | Rejection> {
    if (!this.ready) return notReady()
    const exec = this.deps.store.get('executions', executionId)
    if (exec === undefined) return reject('dispatch_not_found', `执行不存在：${executionId}`)
    if (exec.observed_state !== 'unknown') return exec
    // 整体进串行队列：写入要与事件绑定严格排序（手动触发的操作，慢一点可以接受）。
    await this.queue.run(() => recoverExecution(this.deps, exec))
    return this.deps.store.get('executions', executionId) ?? exec
  }

  /** 扫一遍 staleness（CODE-010）：超时且不可达的非终态执行 → unknown。 */
  scanStaleness(): Promise<number> {
    return scanStale(this.deps, this.queue)
  }

  /** 打开某个 Room 时对它的执行按需探测一次（避免定时器周期内的陈旧显示）。 */
  probeRoom(roomId: string): Promise<number> {
    return scanStale(this.deps, this.queue, roomId)
  }

  /** 按间隔定时扫描（start 之后自动开始；卸载时停止）。 */
  startStalenessScan(): void {
    if (this.scanTimer !== undefined || this.closed) return
    const schedule = (): void => {
      this.scanTimer = this.timers().setTimeout(() => {
        void this.scanStaleness()
          .catch((error: unknown) => { console.error('[orkest] staleness 扫描失败', error) })
          .finally(() => { if (!this.closed) schedule() })
      }, this.deps.stalenessScanMs ?? STALENESS_SCAN_MS)
    }
    schedule()
  }

  /** 等待全部在途交付跑完（测试与关停用）。 */
  async idle(): Promise<void> {
    while (this.inFlight.size > 0) await Promise.allSettled(Array.from(this.inFlight))
    await this.binding.idle()
    await this.hooks.idle()
  }

  private timers(): Timers {
    return this.deps.timers ?? realTimers
  }

  private openWindow(d: Dispatch): void {
    if (this.windows.has(d.dispatch_id)) return
    const handle = this.timers().setTimeout(() => {
      this.windows.delete(d.dispatch_id)
      this.track(deliver(this.deps, this.queue, d.dispatch_id, e => { this.binding.attach(e) }))
    }, this.deps.startWindowMs ?? START_WINDOW_MS)
    this.windows.set(d.dispatch_id, handle)
  }

  private closeWindow(dispatchId: string): void {
    const handle = this.windows.get(dispatchId)
    if (handle === undefined) return
    this.timers().clearTimeout(handle)
    this.windows.delete(dispatchId)
  }

  private track(work: Promise<void>): void {
    const tracked = work.catch(error => { console.error('[orkest] 派工交付失败', error) }).finally(() => { this.inFlight.delete(tracked) })
    this.inFlight.add(tracked)
  }
}
