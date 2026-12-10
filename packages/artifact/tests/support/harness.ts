/**
 * 插件运行时的测试装配：真实 storage domain（临时目录）+ dsh attachments（真实优先，见 `attachments.ts`）+ Core 服务替身。
 *
 * 「插件重启」= 关掉 store 与 domain、在同一目录上重开、新建运行时；Core 侧替身（OutputRef / facet / 快照记录）跨重启保留——
 * 它们是 Core 的持久状态，不随插件重启。
 */
import { createHash } from 'node:crypto'
import { join } from 'node:path'

import type { DeclaredResult, OutputsDeclaredEvent, SnapshotQuality, WorkspaceSnapshotState } from '@qiaozhi/orkest-contracts'

import { artifactRuntime } from '../../src/ports.ts'
import type { ArtifactRuntime } from '../../src/ports.ts'
import { createArtifactStore } from '../../src/store.ts'
import type { ArtifactStore } from '../../src/store.ts'
import { mountAttachments } from './attachments.ts'
import type { AttachmentsHandle } from './attachments.ts'
import { FakeFacets, FakeOutputs, FakeWorkspace, blobOf } from './fakes.ts'
import { bootRealDomain, tempDir } from './real-domain.ts'
import type { RealDomain } from './real-domain.ts'

export const sha256Hex = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')

export interface Harness {
  readonly ws: FakeWorkspace
  readonly outputs: FakeOutputs
  readonly facets: FakeFacets
  readonly att: AttachmentsHandle
  readonly warnings: string[]
  store: ArtifactStore
  rt: ArtifactRuntime
  /** 插件重启：关 store 与 domain，在同一目录上重开、新建运行时。 */
  restart(): Promise<void>
  close(): Promise<void>
}

export async function harness(): Promise<Harness> {
  const dir = await tempDir('orkest-artifact-')
  const att = await mountAttachments(join(dir.path, 'dsh-home'))
  const ws = new FakeWorkspace()
  const outputs = new FakeOutputs()
  const facets = new FakeFacets()
  const warnings: string[] = []
  let domain: RealDomain = await bootRealDomain(join(dir.path, 'storages'))
  const boot = async (): Promise<{ store: ArtifactStore; rt: ArtifactRuntime }> => {
    const store = createArtifactStore(domain.facility)
    await store.open()
    let tick = 0
    const rt = artifactRuntime({
      store, workspace: ws, outputs, facets, attachments: att.port,
      now: () => new Date(Date.UTC(2026, 9, 9, 0, 0, tick++)).toISOString(),
      log: { info: () => {}, warn: m => { warnings.push(m) } },
    })
    return { store, rt }
  }
  const first = await boot()
  const h: Harness = {
    ws, outputs, facets, att, warnings, store: first.store, rt: first.rt,
    async restart() {
      await h.rt.queue.idle()
      await h.store.close()
      await domain.dispose()
      domain = await bootRealDomain(join(dir.path, 'storages'))
      const next = await boot()
      h.store = next.store
      h.rt = next.rt
    },
    async close() {
      await h.rt.queue.idle()
      await h.store.close()
      await domain.dispose()
      await att.dispose()
      await dir.cleanup()
    },
  }
  return h
}

export interface DeclareFile {
  readonly path: string
  readonly text: string
  readonly title?: string
}

export interface DeclareOptions {
  readonly exec: string
  readonly dispatch?: string
  readonly task?: string
  readonly files: readonly DeclareFile[]
  readonly quality?: SnapshotQuality
  readonly state?: WorkspaceSnapshotState
  /** 额外的结算结果（capture / rejected 等），原样附在后面。 */
  readonly extra?: readonly DeclaredResult[]
}

/**
 * 模拟 Core 结算了一个执行的交付件：写后快照树（同时写工作树）、登记 `listDeclaredOutputs` 条目，返回同形的事件。
 */
export function declare(ws: FakeWorkspace, o: DeclareOptions): OutputsDeclaredEvent {
  const results: DeclaredResult[] = o.files.map(f => {
    const bytes = ws.write(o.exec, f.path, f.text)
    return { path: f.path, ...(f.title === undefined ? {} : { title: f.title }), origin: 'snapshot', blob: blobOf(bytes), quality: o.quality ?? 'ok' }
  })
  results.push(...(o.extra ?? []))
  const event: OutputsDeclaredEvent = {
    execution_id: o.exec, dispatch_id: o.dispatch ?? `dsp_${o.exec}`, task_id: o.task ?? 'tsk_1', snapshot_state: o.state ?? 'ok', declared_results: results,
  }
  ws.entries.push({ ...event, declared_settled_at: `2026-10-09T01:00:${String(ws.entries.length).padStart(2, '0')}.000Z`, before_tree: `before-${o.exec}`, after_tree: `after-${o.exec}` })
  return event
}
