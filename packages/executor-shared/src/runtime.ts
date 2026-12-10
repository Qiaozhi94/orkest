/**
 * 本机运行时信息（spec FR-009 / US-005、T015 的另一半）。
 *
 * 组合规则：**一个 adapter 不可用不影响另一个**——每个 adapter 单独探测、单独计时，`local()` 照常返回其余 adapter 的状态。
 * 结论分级（F033 FR-016）：只有探测给出的 `offline` 与确定性失败（缺二进制 / 未登录）记离线；超时与非确定性异常记未知。
 * 额度口径差异由适配器自己写进 `rateLimitsNote`（claude 无对等方法，标 unknown 不猜）。
 */

import { liveValue } from './live.ts'
import type { LiveNumber } from './live.ts'
import { hostname as osHostname } from 'node:os'

import type { AdapterProbe, AdapterRuntimeInfo, ExecutorId, FailureClass, MemberProcessInfo, ObservedTools, RuntimeInfo, RuntimeLiveFacts, RuntimeReadOptions } from '@qiaozhi/orkest-contracts'
import { ExecutorServiceError, executorFailure, isFailureClass, resolveCapabilities } from '@qiaozhi/orkest-contracts'

import { DEFAULT_PROBE_TIMEOUT_MS } from './adapter-registry.ts'
import type { BoundedProbe } from './adapter-registry.ts'
import type { ExecutorAdapter } from './types.ts'

/** 运行时信息需要的注册表视图（生产为 `ExecutorRegistry`）。 */
export interface RuntimeProbeSource {
  adapterIds(): readonly ExecutorId[]
  adapter(executorId: ExecutorId): ExecutorAdapter | undefined
  probeBounded(executorId: ExecutorId, options?: { readonly force?: boolean }): Promise<BoundedProbe | undefined>
  /** F050-CODE-006：适配器实例号（可选；有就随实时事实上报）。 */
  instanceOf?(executorId: ExecutorId): number | undefined
}

/** 运行时信息提供者配置。 */
export interface RuntimeProviderOptions {
  readonly runtimeId: string
  readonly hostname?: string
  readonly executors: RuntimeProbeSource
  readonly now?: () => number
  /** 单个执行器「探测 + 运行时信息」的等待上限（毫秒，缺省 20 秒，F033 FR-016）。 */
  readonly probeTimeoutMs?: LiveNumber
  /** F014 FR-015：该执行器在本实例的成员进程；缺省 = 不上报。 */
  readonly memberProcesses?: (executorId: string) => readonly MemberProcessInfo[]
  /** F014 FR-011：该执行器观测到的工具；缺省 = 不上报。 */
  readonly observedTools?: (executorId: string) => ObservedTools | undefined
  /** F014 FR-014：空闲回收阈值（分钟）。 */
  readonly idleRecycleMinutes?: LiveNumber
}

/** `runtimeInfo()` 抛出这些分类才算确定性离线；其余（协议错误、进程退出、超时…）只记「目录未知」（F033 FR-016）。 */
const DETERMINISTIC_OFFLINE: ReadonlySet<FailureClass> = new Set<FailureClass>(['missing_binary', 'not_signed_in'])

type PublishInfo = (info: AdapterRuntimeInfo) => void
interface PendingInfo {
  readonly adapter: ExecutorAdapter
  readonly promise: Promise<AdapterRuntimeInfo>
  readonly listeners: Set<PublishInfo>
  partial?: AdapterRuntimeInfo
  readonly authRevision: number | undefined
}

/** 组装 `ctx.orkestRuntimes` 的返回值。 */
export class RuntimeInfoProvider {
  private readonly options: RuntimeProviderOptions
  private readonly now: () => number
  private readonly timeoutOption: LiveNumber
  /** F013 T008：每次现读（设置里改了探测超时，下一次组装就用新值）。 */
  private readonly timeoutMs = (): number => liveValue(this.timeoutOption)
  /**
   * 每个执行器至多一次在途 `runtimeInfo()`：超时的等待者离开后，后到的请求合并上去，不叠加查询进程。按适配器实例记（F050 注册代号）：
   * 同 id 删后加回的新适配器不并入旧代的在途查询。
   */
  private readonly infoInflight = new Map<ExecutorId, PendingInfo>()
  /** 等待者都已超时离开后才到的结论（含已验证目录）：下一次请求取用一次，不重新查询。只给同一个适配器实例用。 */
  private readonly lateInfo = new Map<ExecutorId, { readonly adapter: ExecutorAdapter; readonly info: AdapterRuntimeInfo }>()
  private readonly listeners = new Set<(executorId?: string) => void>()

  /**
   * @param options - runtime 标识与执行器注册表。
   */
  constructor(options: RuntimeProviderOptions) {
    this.options = options
    this.now = options.now ?? (() => Date.now())
    this.timeoutOption = options.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS
  }

  /** F014 design §5：实时事实变化（成员进程状态迁移）通知。 */
  subscribe(listener: (executorId?: string) => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /** 由执行器共享层在成员进程状态迁移时调用。 */
  notifyChanged(executorId?: string): void { for (const l of this.listeners) l(executorId) }

  /** F014：不探测、只读进程内的实时事实（成员进程状态、工具观测），按执行器。 */
  live(): ReadonlyMap<ExecutorId, RuntimeLiveFacts> {
    return new Map(this.options.executors.adapterIds().map(id => [id, this.liveOf(id)]))
  }

  private liveOf(executorId: ExecutorId): RuntimeLiveFacts {
    const { memberProcesses: members, observedTools: tools } = this.options
    const observed = tools?.(executorId)
    const adapter = this.options.executors.adapter(executorId)
    const raw = adapter?.effectiveConfig
    const config = typeof raw === 'function' ? raw() : raw // F013 T008：getter 每次现取（设置改了路径，运行时页随之更新）
    const idle = this.options.idleRecycleMinutes
    const displayName = adapter?.descriptor.displayName // F050：改名不探测即可见
    const registration = this.options.executors.instanceOf?.(executorId)
    const codexAuthRevision = adapter?.codexAuthRevision?.()
    return { ...(members === undefined ? {} : { memberProcesses: members(executorId) }), ...(observed === undefined ? {} : { observedTools: observed }), ...(config === undefined ? {} : { effectiveConfig: config }), ...(idle === undefined ? {} : { idleRecycleMinutes: liveValue(idle) }), ...(displayName === undefined ? {} : { displayName }), ...(registration === undefined ? {} : { registration }), ...(codexAuthRevision === undefined ? {} : { codexAuthRevision }) }
  }

  /** 单个 adapter 的探测结果；未注册或此刻未知时返回离线探测（原因写明），不抛。 */
  async probe(executorId: string): Promise<AdapterProbe> {
    const bounded = await this.options.executors.probeBounded(executorId)
    if (bounded?.kind === 'settled') return bounded.probe
    if (bounded?.last !== undefined) return bounded.last
    return {
      executorId,
      state: 'offline',
      offlineReason: bounded === undefined ? `未注册的执行器：${executorId}` : `状态未知：${bounded.reason}`,
      capabilities: {},
      reasons: {},
      observedAt: this.now(),
    }
  }

  /**
   * 本机运行时信息：机器 + 每个 adapter 的状态 / 版本 / 登录 / 额度 / 模型。
   * F050 T020：给了 `executorIds` 时只对其中（已注册的）执行器取信息、`force` 只作用于它们，返回的 `adapters` 只含它们；`[]` = 一个也不取。
   */
  async local(options?: RuntimeReadOptions): Promise<RuntimeInfo> {
    const registered = this.options.executors.adapterIds()
    const ids = options?.executorIds === undefined ? registered : registered.filter(id => options.executorIds!.includes(id))
    const adapters = await Promise.all(ids.map(async id => {
      const info = await this.adapterInfo(id, options?.force === true, options?.onAdapter)
      const { codexAuthRevision: _current, ...live } = this.liveOf(id)
      return { ...info, ...live }
    }))
    return {
      runtimeId: this.options.runtimeId,
      hostname: this.options.hostname ?? hostname(),
      kind: 'local',
      state: 'online',
      observedAt: this.now(),
      adapters,
    }
  }

  /**
   * 单个 adapter：探测与运行时信息共用一个上限（`deadline`）。只有探测给出的 `offline` 与确定性失败才记离线；
   * 超时 / 非确定性异常按 F033 FR-016 记未知——上次在线则「在线、目录未知」，否则「状态未知」。
   */
  private async adapterInfo(executorId: string, force: boolean, onAdapter?: RuntimeReadOptions['onAdapter']): Promise<AdapterRuntimeInfo> {
    const deadline = Date.now() + this.timeoutMs()
    const adapter = this.options.executors.adapter(executorId)
    const bounded = await this.options.executors.probeBounded(executorId, force ? { force: true } : undefined)
    if (adapter === undefined || bounded === undefined) return this.offline(executorId, `未注册的执行器：${executorId}`)
    if (bounded.kind === 'unknown') {
      return bounded.last?.state === 'online' ? this.catalogUnknown(executorId, bounded.reason) : this.stateUnknown(executorId, bounded.reason)
    }
    const probe = bounded.probe
    const publish: PublishInfo = info => {
      const { codexAuthRevision, ...live } = this.liveOf(executorId)
      if (onAdapter === undefined || this.options.executors.adapter(executorId) !== adapter || (info.codexAccount !== undefined && info.codexAuthRevision !== codexAuthRevision)) return
      onAdapter({ ...info, ...live }, {
        descriptor: adapter.descriptor,
        capabilities: resolveCapabilities(adapter.descriptor, probe),
        sealed: typeof adapter.openSealed === 'function',
      })
    }
    if (probe.state === 'offline') {
      // F047 T023：离线不调 runtimeInfo（不对离线 CLI 再拉进程）；探测带了离线也可信的详情（登录态 / 版本 / 不提供额度）就原样并入
      const info: AdapterRuntimeInfo = { ...probe.offlineDetail, executorId, runtimeId: this.options.runtimeId, state: 'offline', ...(probe.offlineReason === undefined ? {} : { reason: probe.offlineReason }), observedAt: probe.observedAt }
      publish(info)
      return info
    }
    const late = this.lateInfo.get(executorId)
    if (late !== undefined && (late.adapter !== adapter || late.info.codexAuthRevision !== adapter.codexAuthRevision?.())) this.lateInfo.delete(executorId)
    else if (!force && late !== undefined && this.infoInflight.get(executorId)?.adapter !== adapter) {
      this.lateInfo.delete(executorId)
      publish(late.info)
      return late.info
    }
    const info = await this.boundedInfo(executorId, adapter, probe, Math.max(0, deadline - Date.now()), publish)
    // F050-CODE-002：等待期间同 id 被删后加回（新适配器实例）——旧实例的读数不交出去
    if (this.options.executors.adapter(executorId) !== adapter) return this.stateUnknown(executorId, '执行器在读取期间被重新注册，这次读数作废')
    publish(info)
    return info
  }

  private async boundedInfo(executorId: string, adapter: ExecutorAdapter, probe: AdapterProbe, budgetMs: number, publish: PublishInfo): Promise<AdapterRuntimeInfo> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const timedOut = Symbol('timeout')
    const timeout = new Promise<typeof timedOut>(resolve => { timer = setTimeout(() => { resolve(timedOut) }, budgetMs) })
    const pending = this.sharedInfo(executorId, adapter, probe)
    const shared = pending.promise
    pending.listeners.add(publish)
    try {
      if (pending.partial !== undefined) publish(pending.partial)
      const result = await Promise.race([shared.then(info => ({ info }), (error: unknown) => ({ error })), timeout])
      if (result === timedOut) {
        // 晚到的结论留给下一次请求取用；本次已返回的结果不变。
        void shared.then(info => { if (this.options.executors.adapter(executorId) === adapter) this.lateInfo.set(executorId, { adapter, info }) }, () => undefined)
        const reason = `运行时信息查询超时（${String(this.timeoutMs())}ms 内未返回）`
        return pending.partial === undefined ? this.catalogUnknown(executorId, reason) : { ...pending.partial, rateLimitsNote: reason }
      }
      if ('info' in result) return result.info
      const failure = failureOf(result.error)
      if (DETERMINISTIC_OFFLINE.has(failure.class)) return this.offline(executorId, `${failure.class}：${failure.message}`)
      return this.catalogUnknown(executorId, `运行时信息查询失败（${failure.class}：${failure.message}）`)
    } finally {
      pending.listeners.delete(publish)
      clearTimeout(timer)
    }
  }

  private sharedInfo(executorId: string, adapter: ExecutorAdapter, probe: AdapterProbe): PendingInfo {
    const pending = this.infoInflight.get(executorId)
    const authRevision = adapter.codexAuthRevision?.()
    if (pending !== undefined && pending.adapter === adapter && pending.authRevision === authRevision) return pending
    // F050 T015（拟新增静默失效）：运行时信息的执行器 id 一律是注册 id，不取适配器自报的——否则额外账号的组合与缺省账号同 ref，
    // 派工静默落到缺省账号。
    const stamp = (info: AdapterRuntimeInfo): AdapterRuntimeInfo => ({ ...info, executorId, ...(authRevision === undefined ? {} : { codexAuthRevision: authRevision }) })
    const tracked = Promise.resolve().then(() => adapter.runtimeInfo(probe, info => {
      if (this.options.executors.adapter(executorId) !== adapter || this.infoInflight.get(executorId) !== entry) return
      entry.partial = stamp(info)
      for (const listener of entry.listeners) listener(entry.partial)
    })).then(stamp).finally(() => {
      if (this.infoInflight.get(executorId)?.promise === tracked) this.infoInflight.delete(executorId)
    })
    tracked.catch(() => undefined)
    const entry: PendingInfo = { adapter, authRevision, promise: tracked, listeners: new Set() }
    this.infoInflight.set(executorId, entry)
    return entry
  }

  private offline(executorId: string, reason: string): AdapterRuntimeInfo {
    return { executorId, runtimeId: this.options.runtimeId, state: 'offline', reason, observedAt: this.now() }
  }

  /** 探测判在线、但这次没拿到目录：在线 + 目录未知（不是离线）。 */
  private catalogUnknown(executorId: string, reason: string): AdapterRuntimeInfo {
    return { executorId, runtimeId: this.options.runtimeId, state: 'online', catalog: { state: 'unknown', reason }, observedAt: this.now() }
  }

  /** 从未拿到过在线结论、这次也没拿到结论：状态未知（`stateUnknown`，不是确定性离线）。 */
  private stateUnknown(executorId: string, reason: string): AdapterRuntimeInfo {
    return { executorId, runtimeId: this.options.runtimeId, state: 'offline', stateUnknown: true, reason: `状态未知：${reason}`, observedAt: this.now() }
  }
}

/** 失败分类：`ExecutorServiceError` 的 `code` 若是失败分类就按它（适配器以它抛出缺二进制 / 未登录），否则走统一归类。 */
function failureOf(error: unknown): { readonly class: FailureClass; readonly message: string } {
  if (error instanceof ExecutorServiceError && isFailureClass(error.code)) return { class: error.code, message: error.message }
  return executorFailure(error)
}

/** 主机名（失败时如实写 unknown，不抛）。 */
function hostname(): string {
  try {
    return osHostname() || (globalThis.process?.env?.['HOSTNAME'] ?? 'unknown')
  } catch {
    return 'unknown'
  }
}
