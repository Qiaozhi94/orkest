/**
 * F015 T013 — `orkestOutputs` / `orkestFacets`：OutputRef 与 FacetEnvelope 的写入服务（spec FR-008 / FR-009 / IR-003；design §4）。
 *
 * - 写入者由 Core 判定：调用方 fiber 所属 loader 条目登记的能力（`orkestCapabilities.ownerOf`），不信任自报；
 *   必须声明了对应贡献（`output.kind` 的 name = kind、`task.facet` 的 name = facet_kind），能力不得是 absent / incompatible。
 * - OutputRef 的 `target_ref` 必须带 `@<rev>`（持久引用，architecture 纪律四）；id 由 `target_ref` 确定性派生，重复创建返回原记录。
 * - FacetEnvelope 的 owner 由 Core 填，按主键 upsert。
 * - 只写自己的两张表，一律经 `CoreStore.put`（静默失效清单 #11）；Core 未就绪（存储不可用）→ not_ready。
 *
 * 与 orkestCapabilities 同：继承 `Service`，方法里用 `this.ctx`（调用方）；字段不用 JS `#` 私有（Cordis 经代理调用方法）。
 */
import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'
import { PLUGIN_CAPABILITY_CONTRACT_VERSION } from '@qiaozhi/orkest-contracts'
import type { FacetEnvelope, FacetUpsert, OutputRef, OutputRefCreate, OutputsRejection, PluginCapabilityDescriptor, PluginContributionKind } from '@qiaozhi/orkest-contracts'
import { facetIdOf, outputRefIdOf } from '@qiaozhi/orkest-core-domain'
import type { CoreStore } from '@qiaozhi/orkest-core-storage'

import type { OrkestCapabilities } from './capabilities.ts'

export interface OutputsServiceConfig {
  /** Core 存储；Core 未启动完成时返回 undefined（写入一律 not_ready）。 */
  readonly store: () => CoreStore | undefined
  readonly now?: () => string
}

/** 持久引用：`<scheme>:<id>@<rev>`，rev 为正整数。 */
const PINNED_REF = /^[a-z][a-z0-9-]*:[^@\s]+@[1-9]\d*$/u

function rejection(code: OutputsRejection['code'], message: string): OutputsRejection {
  return { ok: false, code, message }
}

/** 判定写入者：返回登记的能力，或拒绝。 */
function writerOf(caps: OrkestCapabilities, fiber: unknown, kind: PluginContributionKind, name: string): PluginCapabilityDescriptor | OutputsRejection {
  const descriptor = caps.ownerOf(fiber)
  if (descriptor === undefined) return rejection('owner_mismatch', '调用方没有登记插件能力，不能写 Core 的产出 / facet 记录')
  // 契约版本直接核对登记（插件激活途中 availability 还在过渡态，判不出 incompatible）。
  if (descriptor.contract_version !== PLUGIN_CAPABILITY_CONTRACT_VERSION) return rejection('capability_unavailable', `能力 ${descriptor.id} 的契约版本 v${descriptor.contract_version} 与 Core（v${PLUGIN_CAPABILITY_CONTRACT_VERSION}）不兼容`)
  const state = caps.availability(descriptor.id).state
  if (state === 'absent' || state === 'incompatible') return rejection('capability_unavailable', `能力 ${descriptor.id} 当前为 ${state}`)
  if (!descriptor.contributions.some(c => c.kind === kind && c.name === name)) return rejection('kind_not_registered', `能力 ${descriptor.id} 没有声明 ${kind}「${name}」`)
  return descriptor
}

function isRejection(v: unknown): v is OutputsRejection {
  return typeof v === 'object' && v !== null && (v as { ok?: unknown }).ok === false
}

export class OrkestOutputs extends Service {
  static readonly inject = ['orkestCapabilities']

  private readonly caps: OrkestCapabilities
  private readonly config: OutputsServiceConfig

  constructor(ctx: Context, config: OutputsServiceConfig) {
    super(ctx, 'orkestOutputs')
    this.caps = (ctx as unknown as { orkestCapabilities: OrkestCapabilities }).orkestCapabilities
    this.config = config
  }

  async create(input: OutputRefCreate): Promise<OutputRef | OutputsRejection> {
    const store = this.config.store()
    if (store === undefined) return rejection('not_ready', 'Core 尚未就绪')
    const writer = writerOf(this.caps, this.ctx.fiber, 'output.kind', input.kind)
    if (isRejection(writer)) return writer
    if (!PINNED_REF.test(input.target_ref)) return rejection('floating_ref', `target_ref 必须是带 revision 的持久引用：${input.target_ref}`)
    if (input.title.trim() === '' || input.task_id.trim() === '') return rejection('invalid', 'title 与 task_id 必填')
    const id = outputRefIdOf(input.target_ref)
    const existing = store.get('outputs', id)
    if (existing !== undefined) return existing
    const record: OutputRef = {
      id, task_id: input.task_id, kind: input.kind, target_ref: input.target_ref, title: input.title, owner_capability: writer.id, created_at: (this.config.now ?? nowIso)(),
      ...(input.room_id === undefined ? {} : { room_id: input.room_id }), ...(input.dispatch_id === undefined ? {} : { dispatch_id: input.dispatch_id }),
      ...(input.execution_id === undefined ? {} : { execution_id: input.execution_id }),
      ...(input.source_path === undefined ? {} : { source_path: input.source_path }),
    }
    await store.put('outputs', record)
    return record
  }
}

export class OrkestFacets extends Service {
  static readonly inject = ['orkestCapabilities']

  private readonly caps: OrkestCapabilities
  private readonly config: OutputsServiceConfig

  constructor(ctx: Context, config: OutputsServiceConfig) {
    super(ctx, 'orkestFacets')
    this.caps = (ctx as unknown as { orkestCapabilities: OrkestCapabilities }).orkestCapabilities
    this.config = config
  }

  async upsert(input: FacetUpsert): Promise<FacetEnvelope | OutputsRejection> {
    const store = this.config.store()
    if (store === undefined) return rejection('not_ready', 'Core 尚未就绪')
    const writer = writerOf(this.caps, this.ctx.fiber, 'task.facet', input.facet_kind)
    if (isRejection(writer)) return writer
    const record: FacetEnvelope = {
      id: facetIdOf(writer.id, input.subject_kind, input.subject_id, input.facet_kind), owner_capability: writer.id,
      subject_kind: input.subject_kind, subject_id: input.subject_id, facet_kind: input.facet_kind, schema_version: input.schema_version,
      state_ref: input.state_ref, ...(input.summary === undefined ? {} : { summary: input.summary }), updated_at: (this.config.now ?? nowIso)(),
    }
    await store.put('facets', record)
    return record
  }
}

function nowIso(): string {
  return new Date().toISOString()
}
