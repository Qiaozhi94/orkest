/**
 * ACP 适配器（F007 FR-001 / FR-002 / FR-008 / design §4–§5）：档案 + spawn 入口 → 执行器服务可注册的适配器。
 *
 * `open()` 返回即「已受理」：拉起进程就返回，握手、建会话、核验与首轮在会话里后台推进（R-001 回灌第 2 条）。
 * 宿主工具桩的预检与进程拉起并行（必须在 `session/new` 之前完成），与档案的审批规则表同理。
 * 协议层源码不出现任何 agent 名：agent 的差异全部来自档案（SC-002）。
 */

import { ExecutorServiceError, executorFailure } from '@qiaozhi/orkest-contracts'
import type { AdapterProbe, AdapterRuntimeInfo, ExecutorDescriptor, ModelEffortsRefresh } from '@qiaozhi/orkest-contracts'
import { HOST_TOOLS_ENV, hostToolsStubLaunch, preflightHostToolsStub } from '@qiaozhi/orkest-host-tools-stub'

import { AcpSession } from './session.ts'
import type { AcpHostToolMount, AcpTimeouts } from './session.ts'
import type { AcpTextHandoff } from './text-handoff.ts'
import type { AcpAgentProfile, AcpLaunchPlan, AcpProcessLike, AcpSpawn, AdapterOpenInput, ExecutorAdapter } from './types.ts'

/** 宿主工具桩在 `mcpServers` 里的名字（agent 把工具呈现为 `<名>_<工具>` 等形式，由档案的前缀对上）。 */
export const HOST_TOOLS_SERVER_NAME = 'orkest'

export interface AcpAdapterOptions {
  readonly profile: AcpAgentProfile
  /** 进程入口（执行器插件传 `orkestRunner.spawn`，底层 `ctx.subprocess`）。 */
  readonly spawn: AcpSpawn
  readonly timeouts?: Partial<AcpTimeouts>
}

export class AcpAdapter implements ExecutorAdapter {
  readonly descriptor: ExecutorDescriptor
  readonly requiresRecordedWorkspace: boolean
  readonly #o: AcpAdapterOptions

  constructor(options: AcpAdapterOptions) {
    if (options.profile.descriptor.protocolFamily !== 'acp' && options.profile.acpTransport !== true) throw new Error(`ACP 适配器只接受 protocolFamily = acp（或声明 acpTransport）的档案（收到 ${options.profile.descriptor.protocolFamily}）`)
    this.#o = options
    this.descriptor = options.profile.descriptor
    this.requiresRecordedWorkspace = options.profile.requiresRecordedWorkspace
  }

  probe(): Promise<AdapterProbe> {
    return this.#o.profile.probe()
  }

  runtimeInfo(probe: AdapterProbe): Promise<AdapterRuntimeInfo> {
    return this.#o.profile.runtimeInfo(probe)
  }

  /** F040 IR-001：重新读取深度目录（档案不维护深度目录时结构化地答「不支持」）。 */
  refreshModelEfforts(model?: string): Promise<ModelEffortsRefresh> {
    const refresh = this.#o.profile.refreshModelEfforts
    if (refresh === undefined) return Promise.resolve({ status: 'failed', read: 0, failed: 0, reason: `${this.#o.profile.displayName} 不维护深度目录` })
    return refresh.call(this.#o.profile, model)
  }

  async open(input: AdapterOpenInput): Promise<AcpSession> {
    const profile = this.#o.profile
    let plan: AcpLaunchPlan
    try {
      plan = await profile.prepareLaunch({
        workspace: input.workspace,
        ...(input.env === undefined ? {} : { callerEnv: input.env }),
        ...(input.resumeSessionId === undefined ? {} : { resuming: true }),
        ...(input.recordedLaunchMajor === undefined ? {} : { recordedLaunchMajor: input.recordedLaunchMajor }),
        ...(input.expectedHostToolChannel === undefined ? {} : { expectedHostToolChannel: input.expectedHostToolChannel }),
        ...(input.approvalTier === undefined ? {} : { approvalTier: input.approvalTier }),
      })
    } catch (error) {
      throw asFailure(error)
    }
    // 核验器与拉起并行开跑：spawn 同步抛错时会话还没建，它的 rejection 必须先有人接住（F007-CODE-013）。
    plan.approvalGate?.catch(() => undefined)
    const hostTools = plan.hostToolChannel === 'text_block' ? undefined : this.#mount(input)
    const textHandoff = plan.hostToolChannel === 'text_block' ? textHandoffOf(input) : undefined
    let proc: AcpProcessLike
    try {
      proc = this.#o.spawn({ argv: plan.argv, cwd: input.workspace, env: plan.env })
    } catch (error) {
      throw asFailure(error)
    }
    const session = new AcpSession({
      executorId: this.descriptor.id,
      process: proc,
      workspace: input.workspace,
      prompt: input.prompt,
      displayName: profile.displayName,
      persistentApprovalUnavailable: profile.persistentApprovalUnavailable,
      redact: plan.redact,
      ...(input.resumeSessionId === undefined ? {} : { resumeSessionId: input.resumeSessionId }),
      ...(input.model === undefined ? {} : { model: input.model }),
      ...(input.effort === undefined ? {} : { effort: input.effort }),
      ...(profile.hostToolPrefix === undefined ? {} : { hostToolPrefix: profile.hostToolPrefix }),
      ...(plan.isForbiddenToolCall !== undefined ? { isForbiddenToolCall: plan.isForbiddenToolCall } : profile.isForbiddenToolCall === undefined ? {} : { isForbiddenToolCall: profile.isForbiddenToolCall.bind(profile) }),
      ...(plan.approvalGate === undefined ? {} : { approvalGate: plan.approvalGate }),
      ...(plan.checkAgentInfo === undefined ? {} : { checkAgentInfo: plan.checkAgentInfo }),
      ...(plan.postLaunchCheck === undefined ? {} : { postLaunchCheck: plan.postLaunchCheck }),
      ...(plan.explainEarlyExit === undefined ? {} : { explainEarlyExit: plan.explainEarlyExit }),
      ...(plan.launchMajor === undefined ? {} : { launchMajor: plan.launchMajor }),
      ...(plan.explainResumeFailure === undefined ? {} : { explainResumeFailure: plan.explainResumeFailure }),
      ...(plan.beforeTurn === undefined ? {} : { beforeTurn: plan.beforeTurn }),
      ...(plan.denyEndsTurnNote === undefined ? {} : { denyEndsTurnNote: plan.denyEndsTurnNote }),
      ...(plan.unapprovedResult === undefined ? {} : { unapprovedResult: plan.unapprovedResult }),
      ...(plan.approvalSubjectFromToolCall === true ? { approvalSubjectFromToolCall: true as const } : {}),
      ...(plan.promptFailure === undefined ? {} : { promptFailure: plan.promptFailure }),
      ...(plan.afterOpen !== undefined ? { afterOpen: plan.afterOpen } : profile.afterOpen === undefined ? {} : { afterOpen: profile.afterOpen.bind(profile) }),
      ...(plan.forbiddenEndsProcess === true ? { forbiddenEndsProcess: true as const } : {}),
      ...(profile.onSessionEfforts === undefined ? {} : { onSessionEfforts: (model: string, efforts: readonly string[]) => { profile.onSessionEfforts?.(model, efforts, plan.launchMajor) } }),
      ...(profile.toConfigValue === undefined ? {} : { toConfigValue: profile.toConfigValue.bind(profile) }),
      ...(hostTools === undefined ? {} : { hostTools }),
      ...(textHandoff === undefined ? {} : { textHandoff }),
      ...(plan.timings === undefined ? {} : { timings: plan.timings }),
      ...(this.#o.timeouts === undefined ? {} : { timeouts: this.#o.timeouts }),
    })
    void session.start()
    return session
  }

  /** 宿主工具挂载：桩预检与拉起并行；档案没有宿主工具前缀即不接（不声明、不挂载）。 */
  #mount(input: AdapterOpenInput): AcpHostToolMount | undefined {
    const specs = input.hostTools
    if (specs === undefined || specs.length === 0 || input.onHostToolCall === undefined || this.#o.profile.hostToolPrefix === undefined) return undefined
    const launch = hostToolsStubLaunch(specs)
    const names = specs.map(spec => spec.name)
    return {
      names,
      preflight: preflightHostToolsStub(this.#o.spawn, launch, names, { cwd: input.workspace }),
      mcpServer: { name: HOST_TOOLS_SERVER_NAME, command: launch.command, args: launch.args, env: [{ name: HOST_TOOLS_ENV, value: launch.env[HOST_TOOLS_ENV] ?? '[]' }] },
      onCall: input.onHostToolCall,
    }
  }
}

/** F040 FR-011：文本交接通道只承载 `handoff`（交接块按它的入参 schema 校验）；没登记 handoff 即不开。 */
function textHandoffOf(input: AdapterOpenInput): AcpTextHandoff | undefined {
  const spec = input.hostTools?.find(s => s.name === 'handoff')
  if (spec === undefined || input.onHostToolCall === undefined) return undefined
  return { names: [spec.name], schema: spec.inputSchema, onCall: input.onHostToolCall }
}

/** 任意异常 → 结构化失败（未分类落 protocol，保留原文）。 */
function asFailure(error: unknown): ExecutorServiceError {
  if (error instanceof ExecutorServiceError) return error
  const failure = executorFailure(error)
  return new ExecutorServiceError({ code: failure.class, message: failure.message, ...(failure.detail === undefined ? {} : { details: failure.detail }) })
}
