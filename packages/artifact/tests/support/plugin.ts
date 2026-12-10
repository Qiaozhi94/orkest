/**
 * 以 Cordis 插件方式挂 `@qiaozhi/orkest-artifact`（真实 storage domain + 替身 Core 服务 + attachments），黑盒驱动：
 * 经 `ctx.emit` 发事件、经 `ctx.orkestArtifacts` 调服务、看替身上的写入。
 */
import { join } from 'node:path'

import * as plugin from '../../src/index.ts'
import type { AttachmentsHandle } from './attachments.ts'
import { FakeCapabilities, FakeFacets, FakeOutputs, FakeWorkspace } from './fakes.ts'
import { bootRealDomain } from './real-domain.ts'
import type { RealDomain } from './real-domain.ts'

export interface MountedPlugin {
  readonly domain: RealDomain
  readonly caps: FakeCapabilities
  readonly ws: FakeWorkspace
  readonly outputs: FakeOutputs
  readonly facets: FakeFacets
  emit(event: string, payload: unknown): void
  dispose(): Promise<void>
}

export interface MountOptions {
  readonly ws?: FakeWorkspace
  readonly outputs?: FakeOutputs
  readonly facets?: FakeFacets
}

export async function mountPlugin(root: string, att: AttachmentsHandle, o: MountOptions = {}): Promise<MountedPlugin> {
  const domain = await bootRealDomain(join(root, 'storages'))
  const caps = new FakeCapabilities()
  const ws = o.ws ?? new FakeWorkspace()
  const outputs = o.outputs ?? new FakeOutputs()
  const facets = o.facets ?? new FakeFacets()
  const services: Record<string, unknown> = { orkestCapabilities: caps, orkestOutputs: outputs, orkestFacets: facets, orkestWorkspace: ws, attachments: att.port }
  for (const [name, value] of Object.entries(services)) { domain.ctx.provide(name); domain.ctx.set(name, value) }
  domain.ctx.plugin(plugin as never, {} as never)
  for (let i = 0; i < 300 && caps.reports.size < 3; i++) await new Promise(r => setTimeout(r, 10))
  const ctx = domain.ctx as unknown as { emit(name: string, payload: unknown): void }
  return { domain, caps, ws, outputs, facets, emit: (event, payload) => { ctx.emit(event, payload) }, dispose: () => domain.dispose() }
}

/** 轮询直到条件成立（插件的写入是异步的）。 */
export async function until(cond: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 300; i++) {
    if (cond()) return
    await new Promise(r => setTimeout(r, 10))
  }
  throw new Error(`等待超时：${what}`)
}
