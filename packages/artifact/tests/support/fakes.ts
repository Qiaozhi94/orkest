/**
 * Core 服务替身：`orkestCapabilities` / `orkestOutputs` / `orkestFacets` / `orkestWorkspace`。
 *
 * 只模拟插件看得到的契约语义（contracts 里的形状）：OutputRef 按 `target_ref` 去重、facet 按主键 upsert、
 * `readFile` 只读**后快照树**（与「活的工作树」分开存，用来断言插件从不读工作区）。
 */
import { createHash } from 'node:crypto'

import type {
  OrkestWorkspaceService, DeclaredOutputsEntry, FacetEnvelope, FacetUpsert, OutputRef, OutputRefCreate, OutputsRejection,
  PluginCapabilityDescriptor, PluginCapabilityRegistration, PluginContributionResult, RestorePreviewFileView, WorkspaceChangeSet,
  WorkspaceFileDiff, WorkspaceReadRejection,
} from '@qiaozhi/orkest-contracts'

export class FakeCapabilities {
  readonly registered: PluginCapabilityDescriptor[] = []
  readonly reports = new Map<string, PluginContributionResult>()

  register(descriptor: PluginCapabilityDescriptor): PluginCapabilityRegistration {
    this.registered.push(descriptor)
    return { ok: true, capabilityId: descriptor.id, reportContribution: (name, result) => { this.reports.set(name, result) } }
  }
}

export class FakeOutputs {
  readonly records = new Map<string, OutputRef>()
  calls = 0
  /** 设了就拒绝（模拟 Core 未就绪等）。 */
  reject: OutputsRejection['code'] | undefined

  async create(input: OutputRefCreate): Promise<OutputRef | OutputsRejection> {
    this.calls++
    if (this.reject !== undefined) return { ok: false, code: this.reject, message: this.reject }
    if (!/@[1-9]\d*$/u.test(input.target_ref)) return { ok: false, code: 'floating_ref', message: input.target_ref }
    const existing = this.records.get(input.target_ref)
    if (existing !== undefined) return existing
    const record: OutputRef = { id: `out_${this.records.size + 1}`, owner_capability: 'artifact', created_at: '2026-10-09T00:00:00.000Z', ...input }
    this.records.set(input.target_ref, record)
    return record
  }
}

export class FakeFacets {
  readonly records = new Map<string, FacetEnvelope>()
  calls = 0

  async upsert(input: FacetUpsert): Promise<FacetEnvelope | OutputsRejection> {
    this.calls++
    const id = `${input.subject_kind}:${input.subject_id}:${input.facet_kind}`
    const record: FacetEnvelope = { id, owner_capability: 'artifact', updated_at: '2026-10-09T00:00:00.000Z', ...input }
    this.records.set(id, record)
    return record
  }
}

/** git blob id（`blob <len>\0` + 内容的 sha1），让替身的 blob 与真实形状一致。 */
export function blobOf(bytes: Uint8Array): string {
  return createHash('sha1').update(`blob ${bytes.byteLength}\0`).update(bytes).digest('hex')
}

const enc = new TextEncoder()
export const bytesOf = (text: string): Uint8Array => enc.encode(text)

function rejection(code: WorkspaceReadRejection['code'], message = code): WorkspaceReadRejection {
  return { ok: false, code, message }
}

export class FakeWorkspace implements OrkestWorkspaceService {
  /** 执行 → 后快照树里的普通文件。 */
  readonly afterTrees = new Map<string, Map<string, Uint8Array>>()
  /** 活的工作树（插件不得读它；只用来制造「之后工作区又变了」）。 */
  readonly worktree = new Map<string, Uint8Array>()
  readonly entries: DeclaredOutputsEntry[] = []
  readonly changeSets = new Map<string, WorkspaceChangeSet[]>()
  readonly diffs = new Map<string, WorkspaceFileDiff | WorkspaceReadRejection>()
  readonly calls: { readonly method: string; readonly args: readonly unknown[] }[] = []
  /** 设了就让 `readFile` 返回该拒绝码（模拟 Core 未就绪等）。 */
  readFileRejects: WorkspaceReadRejection['code'] | undefined

  /** 声明一个执行的后快照文件（同时写进工作树，模拟成员写盘）。 */
  write(executionId: string, path: string, text: string): Uint8Array {
    const bytes = bytesOf(text)
    const tree = this.afterTrees.get(executionId) ?? new Map<string, Uint8Array>()
    tree.set(path, bytes)
    this.afterTrees.set(executionId, tree)
    this.worktree.set(path, bytes)
    return bytes
  }

  count(method: string): number {
    return this.calls.filter(c => c.method === method).length
  }

  async readFile(executionId: string, path: string, opts?: { readonly maxBytes?: number }) {
    this.calls.push({ method: 'readFile', args: [executionId, path, opts] })
    if (this.readFileRejects !== undefined) return rejection(this.readFileRejects)
    const bytes = this.afterTrees.get(executionId)?.get(path)
    if (bytes === undefined) return rejection('path_not_in_change_set')
    if (opts?.maxBytes !== undefined && bytes.byteLength > opts.maxBytes) return rejection('too_large')
    return { ok: true as const, bytes: bytes.slice(), blob: blobOf(bytes) }
  }

  async revisionDiff(executionId: string, path: string): Promise<WorkspaceFileDiff | WorkspaceReadRejection> {
    this.calls.push({ method: 'revisionDiff', args: [executionId, path] })
    return this.diffs.get(`${executionId}:${path}`) ?? rejection('path_not_in_change_set')
  }

  listDeclaredOutputs(opts?: { readonly since?: string }): readonly DeclaredOutputsEntry[] {
    this.calls.push({ method: 'listDeclaredOutputs', args: [opts] })
    const since = opts?.since
    return this.entries.filter(e => since === undefined || e.declared_settled_at > since)
  }

  async listChangeSets(taskId: string): Promise<readonly WorkspaceChangeSet[] | WorkspaceReadRejection> {
    this.calls.push({ method: 'listChangeSets', args: [taskId] })
    return this.changeSets.get(taskId) ?? []
  }

  async diff(): Promise<WorkspaceFileDiff | WorkspaceReadRejection> {
    throw new Error('Artifact 插件不应调用 orkestWorkspace.diff')
  }

  async patch(): Promise<{ readonly ok: true; readonly bytes: number } | WorkspaceReadRejection> {
    throw new Error('Artifact 插件不应调用 orkestWorkspace.patch')
  }

  async restorePreview(): Promise<readonly RestorePreviewFileView[] | WorkspaceReadRejection> {
    throw new Error('Artifact 插件不应调用 orkestWorkspace.restorePreview')
  }
}
