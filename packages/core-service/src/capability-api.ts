/**
 * F016 T040 — 插件专用 Cordis 服务 `orkestCapabilityApi`（spec `IR-003` / `IR-004` / `IR-007`；design §4「能力入口的载体」）。
 *
 * 能力入口（能力推荐、补附推荐、结果记录、验收结论上报、Core 读接口）只经这里，**不挂浏览器 Remote 门面**：那些门面是浏览器的
 * 入口，挂上去浏览器就能冒充能力发起推荐、写执行结论或验收结论。调用方身份按 `orkestCapabilities` 的登记判定
 * （`this.ctx` 是绑定调用方的代理，取它的 fiber）：须是某个已登记且可用能力的 owner，Core 收到的 `capabilityId` 取自登记；
 * 否则 `capability_unsupported`。全部经 Core 启动门控（就绪前 `not_ready`）。
 * 插件不得在自己的 `apply` 里同步调用：激活过程中 fiber 尚未 active，能力的 availability 还不是 available，身份判定不通过。
 */
import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'
import type { DeclaredEvidenceCall, EvidenceDeclaredEvent } from '@qiaozhi/orkest-contracts'
import type { AcceptanceReport, Dispatch } from '@qiaozhi/orkest-core-domain'

import type { ReportAcceptanceInput } from './acceptance.ts'
import type { AmendProposedInput, CapabilityProposeInput } from './capability-propose.ts'
import type { OrkestCapabilities } from './capabilities.ts'
import type { Rejection } from './dispatch-types.ts'
import type { ExecutionCalls } from './execution-calls.ts'
import type { CoreGate } from './gate.ts'
import type { RecordOutcomeInput } from './record-outcome.ts'
import { reject } from './rejection.ts'
import type { CapabilityDispatchView } from './capability-read.ts'

export class OrkestCapabilityApi extends Service {
  static readonly inject = ['orkestCapabilities']
  // 用 TS private 而不是 #：Cordis 把服务以代理交给调用方，代理上访问 # 私有成员会抛 TypeError（同 OrkestCapabilities）。
  private readonly gate: CoreGate

  constructor(ctx: Context, config: { readonly gate: CoreGate }) {
    super(ctx, 'orkestCapabilityApi')
    this.gate = config.gate
  }

  /** 调用方是哪个可用能力的 owner（取自登记）。 */
  private owner(): string | Rejection {
    const caps = (this.ctx as unknown as { orkestCapabilities?: OrkestCapabilities }).orkestCapabilities
    const id = caps?.ownerCapabilityOf(this.ctx.fiber)
    return id ?? reject('capability_unsupported', '调用方不是已登记且可用的能力：能力入口只对能力开放')
  }

  private async asCapability<T>(run: (capabilityId: string) => (core: Parameters<Parameters<CoreGate['call']>[0]>[0]) => T | Promise<T>): Promise<T | Rejection> {
    const owner = this.owner()
    if (typeof owner !== 'string') return owner
    return this.gate.call(run(owner))
  }

  proposeForCapability(input: Omit<CapabilityProposeInput, 'capabilityId'>): Promise<Dispatch | Rejection> {
    return this.asCapability(capabilityId => core => core.dispatch.capability.proposeForCapability({ ...input, capabilityId }))
  }

  amendProposed(input: AmendProposedInput): Promise<Dispatch | Rejection> {
    return this.asCapability(() => core => core.dispatch.capability.amendProposed(input))
  }

  recordOutcome(input: RecordOutcomeInput): Promise<Dispatch | Rejection> {
    return this.asCapability(() => core => core.dispatch.capability.recordOutcome(input))
  }

  reportAcceptance(input: Omit<ReportAcceptanceInput, 'capabilityId'>): Promise<AcceptanceReport | Rejection> {
    return this.asCapability(capabilityId => core => core.dispatch.capability.reportAcceptance({ ...input, capabilityId }))
  }

  dispatchView(dispatchId: string): Promise<CapabilityDispatchView | undefined | Rejection> {
    return this.asCapability(() => core => core.projection.capabilityDispatchView(dispatchId))
  }

  dispatchesOf(taskId: string): Promise<readonly CapabilityDispatchView[] | Rejection> {
    return this.asCapability(() => core => core.projection.capabilityDispatchesOf(taskId))
  }

  /** F016 T007：对账——已终态、带收下 evidence 的执行（`since` 按结算时刻）。 */
  listEvidenceDeclared(query: { readonly since?: string }): Promise<readonly EvidenceDeclaredEvent[] | Rejection> {
    return this.asCapability(() => core => core.capabilityReads.listEvidenceDeclared(query))
  }

  /** F016 T007：某执行各次 handoff 调用收下的 evidence（按 call_seq）。 */
  declaredEvidenceOf(executionId: string): Promise<readonly DeclaredEvidenceCall[] | Rejection> {
    return this.asCapability(() => core => core.capabilityReads.declaredEvidenceOf(executionId))
  }

  /** 执行锚点轮的工具调用（命令核对用）：执行器 id、结果正文、命令证据、按 call_id 关联的审批决定；`signal` 透传到会话日志读取（F016-CODE-042）。 */
  executionCalls(executionId: string, signal?: AbortSignal): Promise<ExecutionCalls | Rejection> {
    return this.asCapability(() => core => core.capabilityReads.executionCalls(executionId, signal))
  }

  /** F016-CODE-001：`artifact:<id>@<rev>` 的 revision 回执（OutputRef）所指派工（须属该任务；否则 undefined）。验收覆盖用。 */
  artifactDispatchOf(ref: string, taskId: string): Promise<string | undefined | Rejection> {
    return this.asCapability(() => core => core.capabilityReads.artifactDispatchOf(ref, taskId))
  }
}
