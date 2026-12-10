/**
 * F016 T101–T105：独立验收支架（SDT 轨 B）。在 F003 旅程支架（Core 服务 + 执行器替身 + 真实 storage-domain）上接 Evidence 插件：
 * - 插件运行时用内存 domain（与插件单测同一支架），跨「重启」保留同一份表；
 * - Core 的能力入口是**真实的** `orkestCapabilityApi`（F016-CODE-048）：Cordis + loader，插件以 loader 条目
 *   `@qiaozhi/orkest-evidence` 装载、经真实 `orkestCapabilities` 登记，身份按调用方 fiber 所属条目判定（不自报 capabilityId）；
 *   门控放行到本支架的 Core 服务（`dispatch.capability.*`、能力读视图、`capabilityReads`）；
 * - 插件侧接线就是插件自己的 `wireEvidence`（启动前推主张指针 → 启动对账 → 事件处理），不手抄启动步骤；
 * - 事件：派工服务终态钩子 → `evidence-declared`、`dispatch-transition`，与 Core 插件 `index.ts` 同样以 Cordis 事件发出；
 * - 「停用 / 启用」= loader 条目 disabled 来回切（重新激活即再跑一次 wireEvidence 的启动对账）。
 * Artifact 能力用替身（`resolve` / `diffOf` 同形）：可用性对 `artifact` 按是否给了替身回答。不起 Web 服务、不碰日用 `~/.dsh`。
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

import { Context } from '@deepseek-ai/cordis'
import { EVIDENCE_DECLARED_EVENT } from '@qiaozhi/orkest-contracts'
import type { PluginCapabilityAvailability } from '@qiaozhi/orkest-contracts'

import { OrkestCapabilities, OrkestCapabilityApi, CoreGate, attachEvidenceDeclared, capabilityReadsOf } from '@qiaozhi/orkest-core-service/logic'

import type { ArtifactsLike } from '../../../packages/evidence/src/anchor.ts'
import { ACCEPTANCE_VIEW, EVIDENCE_CAPABILITY, EVIDENCE_PACKAGE } from '../../../packages/evidence/src/capability.ts'
import { DISPATCH_TRANSITION_EVENT, wireEvidence } from '../../../packages/evidence/src/wiring.ts'
import type { CapabilityApiLike, EvidenceWiring } from '../../../packages/evidence/src/wiring.ts'
import { OrkestEvidence, EVIDENCE_SERVICE } from '../../../packages/evidence/src/service.ts'
import { memoryRuntime } from '../../../packages/evidence/tests/support/runtime.ts'
import type { MemoryRuntime } from '../../../packages/evidence/tests/support/runtime.ts'
import { createJourneyHarness } from '../f003/harness.ts'
import type { JourneyHarness } from '../f003/harness.ts'

const REPO = join(import.meta.dirname, '../../..')
const coreRequire = createRequire(join(REPO, 'packages/core-service/package.json'))

export interface EvidenceJourney {
  readonly h: JourneyHarness
  readonly rt: MemoryRuntime
  /** 插件 ctx 上的真实 Core 能力入口（当前激活的那一次）。 */
  readonly api: CapabilityApiLike
  /** 插件服务（验收视图的读与用户动作；当前激活的那一次，经 Cordis 取得）。 */
  readonly evidence: OrkestEvidence
  /** 插件「停用」：loader 条目 disabled（不再收事件，数据保留）；`enable` 重新激活并等启动对账完成。 */
  disable(): Promise<void>
  enable(): Promise<void>
  /** Core 与插件一起重启（插件表保留）。 */
  restart(): Promise<EvidenceJourney>
  settle(): Promise<void>
  close(): Promise<void>
}

interface LoaderLike {
  create(options: { name: string; config?: unknown }): Promise<string>
  update(id: string, options: { disabled?: boolean }): Promise<void>
  import(name: string, getOuterStack?: unknown): Promise<unknown>
}

interface RootLike {
  readonly loader: LoaderLike
  plugin(plugin: unknown, config?: unknown): Promise<unknown>
  inject(deps: readonly string[], fn: (inner: Context) => void): void
  get(name: string): unknown
  emit(name: string, payload: unknown): void
}

interface Activation {
  readonly wiring: EvidenceWiring
  readonly api: CapabilityApiLike
}

async function waitFor<T>(read: () => T | undefined, what: string): Promise<T> {
  for (let i = 0; i < 400; i++) {
    const v = read()
    if (v !== undefined) return v
    await new Promise(r => setTimeout(r, 5))
  }
  throw new Error(`等待超时：${what}`)
}

const available = (id: string, state: PluginCapabilityAvailability['state']): PluginCapabilityAvailability => ({ capability_id: id, state, observed_at: '2026-10-09T08:00:00.000Z' })

async function wire(h: JourneyHarness, rt: MemoryRuntime, artifacts?: ArtifactsLike): Promise<EvidenceJourney> {
  const root = new Context()
  const host = root as unknown as RootLike
  const Loader = (await import(pathToFileURL(coreRequire.resolve('@deepseek-ai/cordis-plugin-loader')).href) as { default: unknown }).default
  await host.plugin(Loader)
  const loader = host.loader
  // Core 侧：能力登记（真实目录）与能力入口（门控放行到本支架的 Core 服务）。
  await host.plugin(OrkestCapabilities, {})
  const gate = new CoreGate()
  gate.open({
    dispatch: h.raw.dispatch, projection: h.raw.projection,
    capabilityReads: capabilityReadsOf({ store: h.raw.store, readSessionEvents: h.raw.executors.readSessionEvents }),
  } as never)
  host.inject(['orkestCapabilities'], inner => { void (inner as unknown as RootLike).plugin(OrkestCapabilityApi, { gate }) })
  if (artifacts !== undefined) { root.provide('orkestArtifacts'); root.set('orkestArtifacts', artifacts) }
  await waitFor(() => host.get('orkestCapabilityApi'), 'orkestCapabilityApi 就绪')

  // 插件侧：以 loader 条目装载，apply 与插件 index.ts 同序（登记 → 接线 → 提供服务）。
  let current: Activation | undefined
  const evidencePlugin = {
    name: 'orkest-evidence', inject: ['orkestCapabilities', 'orkestCapabilityApi'],
    apply(ctx: Context) {
      const c = ctx as unknown as { orkestCapabilities: OrkestCapabilities; orkestCapabilityApi: CapabilityApiLike }
      const registration = c.orkestCapabilities.register(EVIDENCE_CAPABILITY)
      assert.ok(registration.ok, '插件登记能力')
      registration.reportContribution(ACCEPTANCE_VIEW, { ok: true })
      const api = c.orkestCapabilityApi
      const wiring = wireEvidence(ctx, rt, {
        api, availability: id => (id === 'artifact' ? available(id, artifacts === undefined ? 'absent' : 'available') : c.orkestCapabilities.availability(id)),
      })
      ctx.plugin(OrkestEvidence as never, { rt, api } as never)
      current = { wiring, api }
    },
  }
  const original = loader.import.bind(loader)
  loader.import = async (name, stack) => (name === EVIDENCE_PACKAGE ? evidencePlugin : original(name, stack))

  /** 等当前激活的首次启动对账跑完（插件自己的 wireEvidence）与服务就绪。 */
  const activated = async (): Promise<Activation> => {
    const a = await waitFor(() => current, '插件激活')
    assert.equal(await a.wiring.reconciled, true, '启动对账完成（经真实能力入口，身份判定通过）')
    await waitFor(() => host.get(EVIDENCE_SERVICE), 'orkestEvidence 服务就绪')
    return a
  }
  const entry = await loader.create({ name: EVIDENCE_PACKAGE })
  await activated()

  // 事件：与 Core 插件 index.ts 同样以 Cordis 事件发出。
  const emit = (name: string, payload: unknown) => { host.emit(name, payload) }
  const offEvidence = attachEvidenceDeclared({ dispatch: h.raw.dispatch, store: h.raw.store, waitIntake: async () => {}, emit: event => { emit(EVIDENCE_DECLARED_EVENT, event) } })
  const offTransition = h.raw.dispatch.capability.onTransition(event => { emit(DISPATCH_TRANSITION_EVENT, event) })

  const settle = async () => {
    for (let i = 0; i < 6; i++) {
      await new Promise(r => setTimeout(r, 3))
      await h.raw.dispatch.idle()
      await current?.wiring.idle()
      await rt.queue.idle()
    }
  }
  await settle()
  const detach = async () => { offEvidence(); offTransition(); await root.fiber.dispose() }
  return {
    h, rt, settle,
    get api() { return (current ?? assert.fail('插件未激活')).api },
    get evidence() { return host.get(EVIDENCE_SERVICE) as OrkestEvidence },
    disable: async () => { await loader.update(entry, { disabled: true }); current = undefined },
    /** 已启用时先停用再启用（「再启用一次」= 再跑一次启动对账）。 */
    enable: async () => {
      if (current !== undefined) await loader.update(entry, { disabled: true })
      current = undefined
      await loader.update(entry, { disabled: false })
      await activated()
      await settle()
    },
    restart: async () => {
      await detach()
      const next = await h.restart()
      return wire(next, await memoryRuntime(undefined, rt.tables), artifacts)
    },
    close: async () => { await detach(); await h.close() },
  }
}

/** @param artifacts - Artifact 服务替身（F015 `resolve` / `diffOf` 同形）；缺省 = 未安装。 */
export async function createEvidenceJourney(artifacts?: ArtifactsLike): Promise<EvidenceJourney> {
  return wire(await createJourneyHarness(), await memoryRuntime(), artifacts)
}
