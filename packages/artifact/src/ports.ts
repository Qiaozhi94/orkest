/**
 * 插件运行时依赖的端口：Core 服务（`orkestWorkspace` / `orkestOutputs` / `orkestFacets`）与 dsh `attachments`。
 *
 * 全部按结构声明、类型取自 contracts（纯类型 import），不 value-import Core 或上游 attachment 包（静默失效 #5）——
 * 测试用替身即可覆盖全部行为，生产由 `index.ts` 从 Cordis 注入的服务装配。
 */
import type {
  OrkestWorkspaceService, AttachmentRefLike, FacetEnvelope, FacetUpsert, OutputRef, OutputRefCreate, OutputsRejection,
} from '@qiaozhi/orkest-contracts'

import { SerialQueue } from './queue.ts'
import type { ArtifactStore } from './store.ts'

/** 插件用到的 `orkestWorkspace` 子集（只读；不含 diff / patch / restorePreview，那些是资源视图经 Remote 直接调 Core 的）。 */
export type WorkspacePort = Pick<OrkestWorkspaceService, 'readFile' | 'revisionDiff' | 'listDeclaredOutputs' | 'listChangeSets'>

export interface OutputsPort {
  create(input: OutputRefCreate): Promise<OutputRef | OutputsRejection>
}

export interface FacetsPort {
  upsert(input: FacetUpsert): Promise<FacetEnvelope | OutputsRejection>
}

/** dsh `AttachmentStore` 的文件子集（服务名 `attachments`，T003 实测）。错误按 `code` 判别（`ATTACHMENT_CORRUPT` 等）。 */
export interface AttachmentsPort {
  saveFileStream(input: { readonly data: AsyncIterable<Uint8Array>; readonly signal?: AbortSignal; readonly name?: string }): Promise<AttachmentRefLike>
  readFileStream(ref: AttachmentRefLike, signal?: AbortSignal): AsyncIterable<Uint8Array>
}

export interface ArtifactLog {
  info(message: string): void
  warn(message: string): void
}

export interface ArtifactDeps {
  readonly store: ArtifactStore
  readonly workspace: WorkspacePort
  readonly outputs: OutputsPort
  readonly facets: FacetsPort
  readonly attachments: AttachmentsPort
  readonly now?: () => string
  readonly log?: ArtifactLog
}

/** 装配好的运行时：所有 domain 写入经同一条插件级串行队列（design §5「revision 生成」）。 */
export interface ArtifactRuntime {
  readonly store: ArtifactStore
  readonly workspace: WorkspacePort
  readonly outputs: OutputsPort
  readonly facets: FacetsPort
  readonly attachments: AttachmentsPort
  readonly now: () => string
  readonly log: ArtifactLog
  readonly queue: SerialQueue
}

export function artifactRuntime(deps: ArtifactDeps): ArtifactRuntime {
  return {
    store: deps.store,
    workspace: deps.workspace,
    outputs: deps.outputs,
    facets: deps.facets,
    attachments: deps.attachments,
    now: deps.now ?? (() => new Date().toISOString()),
    log: deps.log ?? { info: () => {}, warn: message => { console.warn(`[orkest-artifact] ${message}`) } },
    queue: new SerialQueue(),
  }
}

/** Core 写入服务的拒绝形状。 */
export function isOutputsRejection(value: unknown): value is OutputsRejection {
  return typeof value === 'object' && value !== null && (value as { ok?: unknown }).ok === false
}
