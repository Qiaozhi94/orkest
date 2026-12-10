/**
 * F009 T010 — `orkestCapabilities`：插件能力的登记与 availability（spec FR-010 / IR-002；design §4；system-design §5.3）。
 *
 * 两路事实合成：插件登记（{@link OrkestCapabilities.register}）× 宿主事实（Core 自己 inject 的 loader 条目），判定交给
 * core-domain 的纯函数。三条 Cordis 约束（Round 2 DOC-026，先例上游 `settings.register`）：
 *
 * 1. 继承 `Service`：插件经 `ctx.orkestCapabilities` 取到的是绑定**调用方** ctx 的代理，`register` 里只用 `this.ctx`——
 *    构造时捕获的 ctx 是 Core 自己，拿它做 owner 与清理会把登记绑到 Core、插件 dispose 后仍判可用；
 * 2. owner 判定用 Core 持有的 loader 实例：`#loader.locate(this.ctx.fiber)` 从调用方 fiber 上溯（子插件的 fiber 没有 entry）
 *    得到条目 id，再按 id 取条目比对包名。不写 `this.ctx.loader`：调用方没有 inject loader，Cordis 取属性会抛错；
 * 3. 登记写在 `this.ctx.effect` 里，调用方 fiber dispose 时自动撤销。
 *
 * 上游不提供失败原因文本与变更订阅：availability 在查询时现算，不缓存。字段不用 JS `#` 私有：Cordis 经代理调用方法（`this` 是代理），
 * 读不到 `#` 字段（上游 settings 同样用普通字段）。
 */
import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'
import { KNOWN_PLUGIN_CAPABILITIES } from '@qiaozhi/orkest-contracts'
import type {
  KnownPluginCapability, PluginCapabilityAvailability, PluginCapabilityDescriptor, PluginCapabilityRegistration, PluginCapabilityRejection, PluginContributionResult,
} from '@qiaozhi/orkest-contracts'
import { pluginCapabilityAvailabilityOf } from '@qiaozhi/orkest-core-domain'
import type { HostEntryFact, HostFiberState, PluginRegistrationFact } from '@qiaozhi/orkest-core-domain'

/** Cordis `FiberState` 是跨包 const enum，运行时镜像其取值（与上游 plugin-inventory 同法）。 */
const FIBER_STATE: Readonly<Record<number, HostFiberState>> = { 0: 'pending', 1: 'loading', 2: 'active', 3: 'failed', 4: 'disposed', 5: 'unloading' }

/** 用到的 loader 条目成员（结构类型：不 value-import loader 包）。 */
interface LoaderEntryLike {
  readonly id: string
  readonly options: { readonly name: string; readonly group?: unknown }
  readonly disabled: boolean
  readonly _initTask?: Promise<void>
  readonly _disposing?: number
  readonly fiber?: { readonly state: number; readonly inject?: Readonly<Record<string, { readonly required?: boolean }>> }
  readonly ctx: { get(name: string): unknown }
}

interface LoaderLike {
  entries(): Iterable<LoaderEntryLike>
  locate(fiber?: unknown): string | undefined
}

export interface OrkestCapabilitiesConfig {
  /** 已知能力目录（缺省 `KNOWN_PLUGIN_CAPABILITIES`；测试按 builtin 条目名改写）。 */
  readonly catalog?: readonly KnownPluginCapability[]
  readonly now?: () => string
}

interface Registration {
  readonly descriptor: PluginCapabilityDescriptor
  readonly failures: Map<string, string>
}

function hostFactOf(entry: LoaderEntryLike): HostEntryFact {
  const fiber = entry.fiber
  const fiberState = fiber === undefined ? undefined : (FIBER_STATE[fiber.state] ?? 'unknown')
  const missingInject = fiberState === 'pending'
    ? Object.entries(fiber?.inject ?? {}).filter(([name, meta]) => meta?.required !== false && entry.ctx.get(name) === undefined).map(([name]) => name)
    : []
  return { name: entry.options.name, disabled: entry.disabled, initInFlight: entry._initTask !== undefined, disposing: (entry._disposing ?? 0) > 0, ...(fiberState === undefined ? {} : { fiberState }), missingInject }
}

export class OrkestCapabilities extends Service {
  static readonly inject = ['loader']

  private readonly loaderRef: LoaderLike
  private readonly catalog: readonly KnownPluginCapability[]
  private readonly now: () => string
  private readonly registrations = new Map<string, Registration>()

  constructor(ctx: Context, config: OrkestCapabilitiesConfig = {}) {
    super(ctx, 'orkestCapabilities')
    this.loaderRef = (ctx as unknown as { loader: LoaderLike }).loader
    this.catalog = config.catalog ?? KNOWN_PLUGIN_CAPABILITIES
    this.now = config.now ?? (() => new Date().toISOString())
  }

  /** 插件激活时调用。owner 由调用方 fiber 所属的 loader 条目确定，不信任 descriptor 自报。 */
  register(descriptor: PluginCapabilityDescriptor): PluginCapabilityRegistration | PluginCapabilityRejection {
    const caller = this.ctx
    const entryId = this.loaderRef.locate(caller.fiber)
    const entry = entryId === undefined ? undefined : [...this.loaderRef.entries()].find(e => e.id === entryId)
    if (entry === undefined || entry.options.name !== descriptor.owner_package) {
      const actual = entry?.options.name ?? '（不属于任何 loader 条目）'
      caller.logger?.('orkest').warn?.(`orkestCapabilities: 拒绝登记 ${descriptor.id}——owner_package ${descriptor.owner_package} 与调用方条目 ${actual} 不符`)
      return { ok: false, code: 'owner_mismatch', message: `登记者属于 ${actual}，不是 ${descriptor.owner_package}` }
    }
    // F009-CODE-003：id 与 owner 绑定——目录内的 id 只属于目录项 package；已被另一个 owner 登记的 id 不覆盖（先到先得）。
    const known = this.catalog.find(c => c.id === descriptor.id)
    if (known !== undefined && known.package !== descriptor.owner_package) {
      caller.logger?.('orkest').warn?.(`orkestCapabilities: 拒绝登记 ${descriptor.id}——该能力属于 ${known.package}，登记者是 ${descriptor.owner_package}`)
      return { ok: false, code: 'owner_mismatch', message: `能力 ${descriptor.id} 属于 ${known.package}，不是 ${descriptor.owner_package}` }
    }
    const held = this.registrations.get(descriptor.id)
    if (held !== undefined && held.descriptor.owner_package !== descriptor.owner_package) {
      caller.logger?.('orkest').warn?.(`orkestCapabilities: 拒绝登记 ${descriptor.id}——已由 ${held.descriptor.owner_package} 登记`)
      return { ok: false, code: 'already_registered', message: `能力 ${descriptor.id} 已由 ${held.descriptor.owner_package} 登记` }
    }
    // 同一 owner 重复登记 = 替换：旧登记出表，旧句柄的上报随之忽略（它写的是已出表的对象）。
    const reg: Registration = { descriptor, failures: new Map() }
    caller.effect(() => {
      this.registrations.set(descriptor.id, reg)
      return () => { if (this.registrations.get(descriptor.id) === reg) this.registrations.delete(descriptor.id) }
    }, `orkestCapabilities.register(${descriptor.id})`)
    const declared = new Set(descriptor.contributions.map(c => c.name))
    return {
      ok: true,
      capabilityId: descriptor.id,
      reportContribution: (name: string, result: PluginContributionResult): void => {
        if (this.registrations.get(descriptor.id) !== reg) { caller.logger?.('orkest').warn?.(`orkestCapabilities: ${descriptor.id} 的句柄已被替换或撤销，忽略上报 ${name}`); return }
        if (!declared.has(name)) { caller.logger?.('orkest').warn?.(`orkestCapabilities: ${descriptor.id} 上报了未声明的贡献 ${name}，忽略`); return }
        if (result.ok) reg.failures.delete(name)
        else reg.failures.set(name, result.reason)
      },
    }
  }

  /**
   * F015：调用方 fiber 所属 loader 条目登记的能力（`orkestOutputs` / `orkestFacets` 判定写入者用；不信任调用方自报）。
   * @returns 该条目的登记（descriptor）；不属于任何条目、或条目没登记能力时 undefined。
   */
  ownerOf(fiber: unknown): PluginCapabilityDescriptor | undefined {
    const entryId = this.loaderRef.locate(fiber)
    const entry = entryId === undefined ? undefined : [...this.loaderRef.entries()].find(e => e.id === entryId)
    if (entry === undefined) return undefined
    return [...this.registrations.values()].find(r => r.descriptor.owner_package === entry.options.name)?.descriptor
  }

  availability(capabilityId: string): PluginCapabilityAvailability {
    const cap = this.catalog.find(c => c.id === capabilityId)
    if (cap === undefined) return { capability_id: capabilityId, state: 'absent', reason_code: 'not_installed', observed_at: this.now() }
    const entries = [...this.loaderRef.entries()].filter(e => !e.options.group).map(hostFactOf)
    const reg = this.registrations.get(capabilityId)
    const fact: PluginRegistrationFact | undefined = reg === undefined ? undefined : { descriptor: reg.descriptor, failures: reg.failures }
    const result = pluginCapabilityAvailabilityOf(cap, entries, fact, this.now())
    if (entries.some(e => e.name === cap.package && e.fiberState === 'unknown')) {
      this.ctx.logger?.('orkest').warn?.(`orkestCapabilities: ${capabilityId} 的宿主状态未映射，按兜底 blocked 处理`)
    }
    return result
  }

  /**
   * F016 T040：调用方（按 fiber 所属 loader 条目）是哪个**已登记且可用**能力的 owner；不是任何能力的 owner → undefined。
   * `orkestCapabilityApi` 据此判定身份，不信任入参自报。
   */
  ownerCapabilityOf(fiber: unknown): string | undefined {
    const entryId = this.loaderRef.locate(fiber)
    const entry = entryId === undefined ? undefined : [...this.loaderRef.entries()].find(e => e.id === entryId)
    if (entry === undefined) return undefined
    for (const [id, reg] of this.registrations) {
      if (reg.descriptor.owner_package !== entry.options.name) continue
      const state = this.availability(id).state
      if (state === 'available' || state === 'degraded') return id
    }
    return undefined
  }

  list(): PluginCapabilityAvailability[] {
    return this.catalog.map(c => this.availability(c.id))
  }
}
