/**
 * F016 — 派工服务上的能力入口（`DispatchService.capability`）：能力推荐、补附推荐、执行结果记录、验收结论上报与派工迁移通知。
 *
 * 只给 `orkestCapabilityApi`（插件专用 Cordis 服务，身份按能力登记判定）与 Core 内部装配用，不挂浏览器 Remote 门面
 * （design §4「能力入口的载体」）。写入与派工服务共用同一个串行队列：补附与确认互斥、验收与采纳重算互斥。
 */
import { effectiveTaskOf } from '@qiaozhi/orkest-core-domain'
import type { AcceptanceReport, Dispatch } from '@qiaozhi/orkest-core-domain'

import { acceptanceReportsOf, reportAcceptance } from './acceptance.ts'
import type { ReportAcceptanceInput } from './acceptance.ts'
import { amendProposed, proposeForCapability } from './capability-propose.ts'
import type { AmendProposedInput, CapabilityProposeInput } from './capability-propose.ts'
import type { DispatchDeps, Rejection } from './dispatch-types.ts'
import type { DispatchHooks } from './hooks.ts'
import type { SerialQueue } from './queue.ts'
import type { ProposeInput } from './recommendation.ts'
import { recordOutcome, replayOutcomeRecommendations } from './record-outcome.ts'
import type { RecordOutcomeDeps, RecordOutcomeInput } from './record-outcome.ts'
import { notReady } from './rejection.ts'

/** F016：派工迁移通知的载荷（`orkest/dispatch-transition`）。 */
export interface DispatchTransition {
  readonly dispatch_id: string
  readonly task_id?: string
  readonly to: Dispatch['state']
  readonly at: string
}

export interface CapabilityEntriesHost {
  readonly deps: DispatchDeps
  readonly queue: SerialQueue
  readonly hooks: DispatchHooks
  /** 启动对账已完成（之前一律 `not_ready`）。 */
  readonly ready: () => boolean
  readonly propose: (input: ProposeInput) => Promise<Dispatch | Rejection>
}

export class CapabilityEntries {
  private readonly host: CapabilityEntriesHost
  /** 该执行在途的 handoff 受理处理完（startDispatch 建受理后接上；之前 / 停止后不等）。 */
  private waitIntake: ((executionId: string) => Promise<void>) | undefined

  constructor(host: CapabilityEntriesHost) {
    this.host = host
  }

  /** F016-CODE-039：接上受理的 idle（startDispatch 里调；undefined = 撤下）。 */
  setWaitIntake(wait: ((executionId: string) => Promise<void>) | undefined): void {
    this.waitIntake = wait
  }

  /** 执行节点的具名结果——先写 node_outcome，再按「验证」组合出边落推荐（record-outcome.ts）。 */
  async recordOutcome(input: RecordOutcomeInput): Promise<Dispatch | Rejection> {
    if (!this.host.ready()) return notReady()
    return recordOutcome(this.outcomeDeps(), input)
  }

  /** 能力（插件）提出的推荐派工（capability-propose.ts）。调用方身份由 Cordis 服务包装判定。 */
  async proposeForCapability(input: CapabilityProposeInput): Promise<Dispatch | Rejection> {
    if (!this.host.ready()) return notReady()
    return proposeForCapability(this.host.deps, this.host.propose, input)
  }

  /** 对仍是 proposed 的推荐并入 Finding（只改 finding_brief，不改指令）；与确认在同一串行队列里互斥。 */
  async amendProposed(input: AmendProposedInput): Promise<Dispatch | Rejection> {
    if (!this.host.ready()) return notReady()
    return this.host.queue.run(() => amendProposed(this.host.deps, input))
  }

  /** 验收结论上报（acceptance.ts）；在派工服务的串行队列里写入与重算采纳。 */
  async reportAcceptance(input: ReportAcceptanceInput): Promise<AcceptanceReport | Rejection> {
    if (!this.host.ready()) return notReady()
    return this.host.queue.run(() => reportAcceptance(this.host.deps, input))
  }

  /** 本 Room 所属任务的验收结论上报（RoomView 用）。 */
  acceptanceReportsOf(roomId: string): readonly AcceptanceReport[] {
    return acceptanceReportsOf(this.host.deps, roomId)
  }

  /** 启动补发「有结果而推荐没落」的执行派工。 */
  async replayOutcomeRecommendations(): Promise<void> {
    await replayOutcomeRecommendations(this.outcomeDeps())
  }

  /**
   * T040（TR-004）：派工进入 submitted 与终态时的统一通知（能力经 `orkest/dispatch-transition` 事件收到，写 Finding 的 sent、
   * 排命令核对）。复用既有的提交 / 终态钩子；返回退订函数。
   */
  onTransition(listener: (event: DispatchTransition) => void): () => void {
    // F011 FR-013：事件的 task_id 是有效任务（Room 现属任务）。
    const taskOf = (d: Dispatch) => effectiveTaskOf(d, this.host.deps.store.list('rooms'))
    const of = (d: Dispatch, t = taskOf(d)): DispatchTransition => ({ dispatch_id: d.dispatch_id, ...(t === undefined ? {} : { task_id: t }), to: d.state, at: d.settled_at ?? d.submitted_at ?? this.host.deps.now() })
    const offSubmitted = this.host.hooks.onSubmitted(d => { listener(of(d)) })
    // F016-CODE-039：终态先等该执行在途的受理落盘（插件据此排命令核对、读 failure_class），不依赖落推荐监听器排在前面。
    const offTerminal = this.host.hooks.onTerminal(async d => {
      const exec = this.host.deps.store.list('executions').filter(e => e.dispatch_id === d.dispatch_id).sort((a, b) => b.sequence - a.sequence)[0]
      if (exec !== undefined) await this.waitIntake?.(exec.execution_id).catch(() => undefined)
      listener(of(d))
    })
    return () => { offSubmitted(); offTerminal() }
  }

  private outcomeDeps(): RecordOutcomeDeps {
    return { ...this.host.deps, propose: this.host.propose, write: fn => this.host.queue.run(fn) }
  }
}
