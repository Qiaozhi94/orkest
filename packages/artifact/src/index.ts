/**
 * `@qiaozhi/orkest-artifact` —— Artifact 插件（F015 FR-006 / FR-007 / FR-008 / FR-009 / FR-012，DR-005）。
 *
 * 成员声明（或用户登记）的交付件 → 不可变 revision（内容存 dsh `attachments`）→ Core 的 OutputRef 与「产出 N」facet；
 * 对外提供解析与取差服务。插件只经 Cordis 服务与事件与 Core 协作：类型取自 contracts，不 value-import Core 或别的插件
 * （静默失效 #5）；自有 domain `orkest-artifact`（#2 / #11 见 `schema.ts` / `store.ts`）。
 */
import type { Context } from '@deepseek-ai/cordis'
import { OUTPUTS_DECLARED_EVENT } from '@qiaozhi/orkest-contracts'
import type { OutputsDeclaredEvent, PluginCapabilityRegistration, PluginCapabilityRejection, PluginCapabilityDescriptor } from '@qiaozhi/orkest-contracts'

import { ARTIFACT_CAPABILITY, ARTIFACT_COUNT_FACET, ARTIFACT_OUTPUT_KIND, RESOURCES_VIEW } from './capability.ts'
import { describe } from './content.ts'
import { artifactRuntime } from './ports.ts'
import type { AttachmentsPort, FacetsPort, OutputsPort, WorkspacePort } from './ports.ts'
import { reconcileOnStartup } from './reconcile.ts'
import { OrkestArtifacts } from './service.ts'
import { onOutputsDeclared } from './revisions.ts'
import { createArtifactStore } from './store.ts'
import type { DomainFacilityLike, InstanceLockLike } from './store.ts'

export * from './capability.ts'
export * from './ports.ts'
export * from './reconcile.ts'
export * from './refs.ts'
export * from './register-change.ts'
export * from './resolve.ts'
export * from './revisions.ts'
export * from './schema.ts'
export * from './service.ts'
export * from './store.ts'

/** Cordis 插件名。 */
export const name = 'orkest-artifact'

/** 全部必需：缺任何一项插件不激活（availability 由 Core 判 `blocked{waiting_dependency}`）。 */
export const inject = ['storageDomain', 'orkestCapabilities', 'orkestOutputs', 'orkestFacets', 'orkestWorkspace', 'attachments'] as const

/** 行配置（v0.1 无可配项）。 */
export type Config = Record<string, never>

interface CapabilitiesLike {
  register(descriptor: PluginCapabilityDescriptor): PluginCapabilityRegistration | PluginCapabilityRejection
}

interface HostContext {
  readonly storageDomain: DomainFacilityLike
  readonly orkestCapabilities: CapabilitiesLike
  readonly orkestOutputs: OutputsPort
  readonly orkestFacets: FacetsPort
  readonly orkestWorkspace: WorkspacePort
  readonly attachments: AttachmentsPort
}

/** 卸载 / 宿主关停时等在途写入落完的上限（之后照常关域；未完成的登记由下次启动对账补）。 */
const DRAIN_BUDGET_MS = 3000

async function within(promise: Promise<void>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  await Promise.race([promise, new Promise<void>(resolve => { timer = setTimeout(resolve, ms) })])
  clearTimeout(timer)
}

/** 日志同时写 stdout（dsh web 下 ctx.logger 不刷新到控制台，F001 实测）。 */
function logger(ctx: Context): { info(message: string): void; warn(message: string): void } {
  const base = (ctx as unknown as { logger?: (name: string) => { info?(m: string): void; warn?(m: string): void } }).logger?.('orkest-artifact')
  return {
    info: message => { base?.info?.(message); process.stdout.write(`[orkest-artifact] ${message}\n`) },
    warn: message => { base?.warn?.(message); process.stderr.write(`[orkest-artifact] ${message}\n`) },
  }
}

export async function apply(ctx: Context): Promise<void> {
  const host = ctx as unknown as HostContext
  const log = logger(ctx)
  const registration = host.orkestCapabilities.register(ARTIFACT_CAPABILITY)
  if (!registration.ok) {
    // 登记被拒（owner 不符 / 已被别的包登记）：Core 不会接受本插件写的 OutputRef，不继续接线。
    log.warn(`能力登记被拒（${registration.code}）：${registration.message}`)
    return
  }
  // 资源视图是客户端贡献：服务端没有要注册的东西；视图缺失由页面内规则判 `view_missing`。
  registration.reportContribution(RESOURCES_VIEW, { ok: true })

  let drain: () => Promise<void> = () => Promise.resolve()
  const store = createArtifactStore(host.storageDomain, {
    lock: () => ctx.get('orkestInstanceLock' as never) as InstanceLockLike | undefined,
    // 宿主整体关停时 facility / 后端与本插件并行卸载：先等队列里的在途写入（有上限）再关域。
    beforeDomainClose: () => drain(),
  })
  ctx.effect(() => async () => { await drain(); await store.close() }, 'orkest-artifact.store')
  try {
    await store.open()
  } catch (error) {
    const reason = `存储域打不开：${error instanceof Error ? error.message : String(error)}`
    registration.reportContribution(ARTIFACT_OUTPUT_KIND, { ok: false, reason })
    registration.reportContribution(ARTIFACT_COUNT_FACET, { ok: false, reason })
    log.warn(reason)
    return
  }
  const rt = artifactRuntime({
    store, workspace: host.orkestWorkspace, outputs: host.orkestOutputs, facets: host.orkestFacets, attachments: host.attachments, log,
  })
  drain = () => within(rt.queue.idle(), DRAIN_BUDGET_MS)
  // 事件只作通知（进程内）；不依赖它不丢——启动对账按 Core 已落的结算结果补登（NFR-002）。
  ;(ctx as unknown as { on(name: string, listener: (event: OutputsDeclaredEvent) => void): () => void }).on(OUTPUTS_DECLARED_EVENT, event => {
    void onOutputsDeclared(rt, event).catch((error: unknown) => { log.warn(`处理 ${OUTPUTS_DECLARED_EVENT}（${event.execution_id}）失败：${describe(error)}`) })
  })
  new OrkestArtifacts(ctx, rt)
  registration.reportContribution(ARTIFACT_OUTPUT_KIND, { ok: true })
  registration.reportContribution(ARTIFACT_COUNT_FACET, { ok: true })
  void reconcileOnStartup(rt).catch((error: unknown) => { log.warn(`启动对账失败（下次启动重试）：${describe(error)}`) })
}
