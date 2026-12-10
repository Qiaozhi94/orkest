/**
 * `@qiaozhi/orkest-evidence` —— Evidence / Acceptance 插件（F016 DR-001 / FR-013）。
 *
 * 主张—论证—证据树、检视 Finding、执行的命令核对、验收结论与验收视图。插件只经 Cordis 服务与事件与 Core 协作：类型取自
 * contracts，不 value-import Core 或别的插件（静默失效 #5）；自有 domain `orkest-evidence`（#2 / #11 见 `schema.ts` / `store.ts`）。
 */
import type { Context } from '@deepseek-ai/cordis'
import type {
  DispatchPolicyInput, DispatchPolicyResult, PluginCapabilityAvailability, TaskActionDescriptor, PluginCapabilityDescriptor, PluginCapabilityRegistration, PluginCapabilityRejection,
} from '@qiaozhi/orkest-contracts'

import { ACCEPTANCE_ACTION, ACCEPTANCE_FACET, ACCEPTANCE_VIEW, EVIDENCE_CAPABILITY, EXECUTE_POLICY } from './capability.ts'
import { ACCEPTANCE_ACTIONS, createProgressReporter } from './progress.ts'
import type { FacetsLike } from './progress.ts'
import { executePolicy } from './policy.ts'
import { SerialQueue } from './queue.ts'
import { createEvidenceStore } from './store.ts'
import { wireEvidence } from './wiring.ts'
import { OrkestEvidence } from './service.ts'
import type { CapabilityApiLike } from './wiring.ts'
import type { EvidenceRuntime } from './runtime.ts'
import type { DomainFacilityLike, InstanceLockLike } from './store.ts'

export * from './capability.ts'
export * from './policy.ts'
export * from './queue.ts'
export * from './runtime.ts'
export * from './schema.ts'
export * from './store.ts'
export * from './service.ts'
export * from './view.ts'

/** Cordis 插件名。 */
export const name = 'orkest-evidence'

/** 全部必需：缺任何一项插件不激活（availability 由 Core 判 `blocked{waiting_dependency}`）。 */
export const inject = ['storageDomain', 'orkestCapabilities', 'orkestCapabilityApi', 'orkestPolicies', 'orkestActions', 'orkestFacets'] as const

/** 行配置（v0.1 无可配项）。 */
export type Config = Record<string, never>

interface CapabilitiesLike {
  register(descriptor: PluginCapabilityDescriptor): PluginCapabilityRegistration | PluginCapabilityRejection
  availability(capabilityId: string): PluginCapabilityAvailability
}

interface PoliciesLike {
  register(check: (input: DispatchPolicyInput) => DispatchPolicyResult): () => void
}

interface HostContext {
  readonly storageDomain: DomainFacilityLike
  readonly orkestCapabilities: CapabilitiesLike
  readonly orkestPolicies: PoliciesLike
  readonly orkestCapabilityApi: CapabilityApiLike
  readonly orkestActions: { register(actions: readonly TaskActionDescriptor[]): () => void }
  readonly orkestFacets: FacetsLike
}

/** 卸载 / 宿主关停时等在途写入落完的上限。 */
const DRAIN_BUDGET_MS = 3000

async function within(promise: Promise<void>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  await Promise.race([promise, new Promise<void>(resolve => { timer = setTimeout(resolve, ms) })])
  clearTimeout(timer)
}

/** 日志同时写 stdout（dsh web 下 ctx.logger 不刷新到控制台，F001 实测）。 */
function logger(ctx: Context): EvidenceRuntime['log'] {
  const base = (ctx as unknown as { logger?: (name: string) => { info?(m: string): void; warn?(m: string): void } }).logger?.('orkest-evidence')
  return {
    info: message => { base?.info?.(message); process.stdout.write(`[orkest-evidence] ${message}\n`) },
    warn: message => { base?.warn?.(message); process.stderr.write(`[orkest-evidence] ${message}\n`) },
  }
}

export async function apply(ctx: Context): Promise<void> {
  const host = ctx as unknown as HostContext
  const log = logger(ctx)
  const registration = host.orkestCapabilities.register(EVIDENCE_CAPABILITY)
  if (!registration.ok) {
    // 登记被拒（owner 不符 / 已被别的包登记）：Core 不会受理本插件的能力调用，不继续接线。
    log.warn(`能力登记被拒（${registration.code}）：${registration.message}`)
    return
  }
  // 「执行」只派给能取证的执行器（orkestPolicies 以调用方 fiber 登记：插件停用 / 卸载即撤销）。
  host.orkestPolicies.register(executePolicy)
  registration.reportContribution(EXECUTE_POLICY, { ok: true })
  const queue = new SerialQueue()
  const drain = () => within(queue.idle(), DRAIN_BUDGET_MS)
  const store = createEvidenceStore(host.storageDomain, {
    lock: () => ctx.get('orkestInstanceLock' as never) as InstanceLockLike | undefined,
    // 宿主整体关停时 facility / 后端与本插件并行卸载：先等队列里的在途写入（有上限）再关域。
    beforeDomainClose: drain,
  })
  ctx.effect(() => async () => { await drain(); await store.close() }, 'orkest-evidence.store')
  try {
    await store.open()
  } catch (error) {
    const reason = `存储域打不开：${error instanceof Error ? error.message : String(error)}`
    registration.reportContribution(ACCEPTANCE_VIEW, { ok: false, reason })
    log.warn(reason)
    return
  }
  // 验收视图是客户端贡献：服务端没有要注册的东西；视图缺失由页面内规则判 `view_missing`。
  registration.reportContribution(ACCEPTANCE_VIEW, { ok: true })
  const rt: EvidenceRuntime = { store, queue, now: () => new Date().toISOString(), log }
  // 任务头「验收」动作与验收进度 facet（T030）。
  host.orkestActions.register(ACCEPTANCE_ACTIONS)
  registration.reportContribution(ACCEPTANCE_ACTION, { ok: true })
  const progress = createProgressReporter(rt, host.orkestCapabilityApi, () => host.orkestFacets)
  ctx.effect(() => () => { progress.dispose() }, 'orkest-evidence.progress')
  registration.reportContribution(ACCEPTANCE_FACET, { ok: true })
  wireEvidence(ctx, rt, { api: host.orkestCapabilityApi, availability: id => host.orkestCapabilities.availability(id), onTaskChanged: id => { progress.touch(id) } })
  // 验收视图的读与用户动作（浏览器经本插件的 Remote 门面调用；存储域打开之后才提供）。
  ctx.plugin(OrkestEvidence as never, { rt, api: host.orkestCapabilityApi, onTaskChanged: (id: string) => { progress.touch(id) } } as never)
}
