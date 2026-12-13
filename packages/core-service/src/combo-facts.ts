/**
 * F033 T051（FR-016 / D-023）—— 组合事实：探测结论分级、复用与上限。
 * - **三态**：已验证目录出 `available`；目录 / 状态未知时沿用上次已验证目录记 `unknown` + `catalogStale`；确定性离线（有上次目录）记
 *   `unavailable` + 原因；从未验证过的不臆造组合，只在执行器级事实登记。已验证目录按执行器留在进程内，不落盘。
 * - **复用**：最近一次**已验证**结论 30 秒内复用（未知不占时长）；`force` 跳过；`allowStale` 有窗口内已验证结论即返回并后台刷新。
 * - **上限**：单执行器等待上限在注册表；`probeOnce` 再加总上限兜底，超时返回已拿到的部分、其余记未知，晚到的照常记入已验证目录。
 * 不含装饰器、不依赖 Cordis：装配层（wiring.ts）构造一份，Remote 门面与校验共用。
 */
import { catalogStateOf, codexAccountReason, isPrivateCodexExecutor } from '@qiaozhi/orkest-contracts'
import type { ExecutorService, RuntimeReadOptions, RuntimeService } from '@qiaozhi/orkest-contracts'
import type { ObservedLimit } from '@qiaozhi/orkest-core-domain'

import { adapterVerified, buildComboFacts, catalogOf, executorsOf, isVerified, optionOf } from './combo-facts-catalog.ts'
import { descriptorNameOf, keepRegistered, mergeTargeted, overlayPrivateCodexAuth, partialProbe, reconcilePrivateCodexProbe, sameTargetedKey, snapshotCodexRevs, targetedKeyOf } from './combo-facts-merge.ts'
import type { VerifiedCatalog } from './combo-facts-catalog.ts'
import type { PartialAdapter, RecordedCodexAuth, TargetedKey } from './combo-facts-merge.ts'
import type { ComboFact, ComboFactsOptions, ComboFactsRead } from './dispatch-types.ts'
import type { ComboOption, StartOptions } from './types.ts'

/** 一次探测的原始结论（执行器清单 + 本机运行时信息）。 */
export interface ProbeResult {
  readonly listings: Awaited<ReturnType<ExecutorService['list']>>
  readonly runtime: Awaited<ReturnType<RuntimeService['local']>>
}

/** handoff 校验复用最近一次已验证结论的时长（真实探测要几秒）。 */
export const COMBO_FACTS_TTL_MS = 30_000
/** `probeOnce` 的总上限：略大于单个执行器的等待上限（executor-shared 缺省 20 秒）。 */
export const PROBE_TOTAL_TIMEOUT_MS = 25_000

export interface ComboFactsSourceDeps {
  readonly executors: Pick<ExecutorService, 'list'>
  readonly runtimes: Pick<RuntimeService, 'local' | 'live'>
  /** 组合标签用的显示名（装配层持有；完整探测结束时顺带刷新）。 */
  readonly displayNames: Map<string, string>
  readonly displayNameOf: (executorId: string) => string
  /** 完整探测结束时的回调（派工可用性缓存顺带收下结论，省一次探测）。 */
  readonly onProbe?: (probe: ProbeResult) => void
  /** 已验证结论的复用时长（毫秒，缺省 {@link COMBO_FACTS_TTL_MS}）。 */
  readonly ttlMs?: number
  /** `probeOnce` 的总上限（毫秒，缺省 {@link PROBE_TOTAL_TIMEOUT_MS}）。 */
  readonly totalTimeoutMs?: number
  /** F014 T009：还在生效的额度观测（从派工现算，`observedLimitsOf`）；缺省 = 不叠加。 */
  readonly observedLimits?: () => readonly ObservedLimit[]
  /** F014 T019：探测开始与结束时回调（运行时工作面的「检查中」与推送）。 */
  readonly onProbeState?: () => void
  /** 时钟（缺省 `Date.now`；测试注入）。 */
  readonly now?: () => number
}

export class ComboFactsSource {
  readonly #deps: ComboFactsSourceDeps
  #probing: Promise<ProbeResult> | undefined
  /** F014 FR-017：进行中的重新检查（含排队等普通探测结束的）。 */
  #fresher: Promise<ProbeResult> | undefined
  /** 最近一次探测（含带未知的、含总上限截断的部分结论）：交付挂协作元信息用。 */
  #last: { readonly at: number; readonly probe: ProbeResult } | undefined
  /** 最近一次**已验证**的探测：只有它占复用时长、供 `allowStale` 取用（未知结论不进复用缓存）。 */
  #lastVerified: { readonly at: number; readonly probe: ProbeResult } | undefined
  /** F033-CODE-009：每个执行器最近一次给出确定结论（已验证 / 不报目录 / 确定性离线）的时刻；未知不更新。 */
  readonly #verifiedAt = new Map<string, number>()
  readonly #catalogs = new Map<string, VerifiedCatalog>()
  readonly #codexAuth = new Map<string, RecordedCodexAuth>()
  /** F050 T020 / F054-CODE-004：在途的定向检查（按集合代次、注册代与认证修订合流）。 */
  readonly #targeted = new Map<string, { readonly key: TargetedKey; readonly run: Promise<ProbeResult> }>()
  readonly #mergedTarget = new Map<string, TargetedKey>()
  /** F050-CODE-002：注册集合变化即换代；开始于旧代的探测（含定向）晚到只返回给调用方，不记入最近 / 已验证结论与目录。 */
  #generation = 0
  #probeSeq = 0

  constructor(deps: ComboFactsSourceDeps) {
    this.#deps = deps
  }

  #now(): number { return (this.#deps.now ?? Date.now)() }

  /** 探测一次（并发调用合并成一次；结束后下一次调用重新探测）。 */
  probeOnce(): Promise<ProbeResult> {
    if (this.#probing !== undefined) return this.#probing
    return this.#track(this.#probe(false))
  }

  /**
   * F014 FR-017（重新检查）：跳过复用时长与执行器侧的读数缓存（Claude 额度）。不并入进行中的普通探测（它可能读的是缓存），等它结束再探一次；
   * 探测结束前再调用合并到同一次。
   */
  probeFresh(executorId?: string): Promise<ProbeResult> {
    if (executorId !== undefined) return this.#probeTargeted(executorId)
    if (this.#fresher !== undefined) return this.#fresher
    const prior = this.#probing?.then(() => undefined, () => undefined) ?? Promise.resolve()
    const run = prior.then(() => this.#track(this.#probe(true))).finally(() => { this.#fresher = undefined })
    this.#fresher = run
    this.#deps.onProbeState?.()
    return run
  }

  /**
   * F050 T020（design §5「定向重新检查」）：只重查一个执行器（运行时信息强制取、能力位只重探它），按 id 合并进最近 / 已验证探测，
   * 其它执行器读数与探测时间不变；同一执行器在途合流；从没完整探测过就先完整探测一次。@param executorId - 执行器 id。
   */
  #probeTargeted(executorId: string): Promise<ProbeResult> {
    const key = targetedKeyOf(this.#generation, this.#deps.runtimes.live?.()?.get(executorId))
    const pending = this.#targeted.get(executorId)
    // F050-CODE-002 / F054-CODE-004：在途合流认同一集合代、注册代与认证修订；旧修订晚到作废，已合入最新修订则直接返回，否则补查
    if (pending !== undefined && sameTargetedKey(pending.key, key)) return pending.run
    const seq = ++this.#probeSeq
    const run: Promise<ProbeResult> = (async (): Promise<ProbeResult> => {
      if (this.#last === undefined) {
        const first = await this.probeOnce()
        const current = targetedKeyOf(this.#generation, this.#deps.runtimes.live?.()?.get(executorId))
        if (this.#last === undefined || (sameTargetedKey(key, current) && (key.authRevision === undefined || first.runtime.adapters.find(a => a.executorId === executorId)?.codexAuthRevision === key.authRevision))) return first
      }
      // F050-CODE-004：与全量重查同一顺序——先起强制的运行时探测（同步登记在途），清单的普通探测随后并入同一次，读数同源
      const local = this.#deps.runtimes.local({ force: true, executorIds: [executorId] })
      const [listings, runtime] = await Promise.all([this.#deps.executors.list({ refreshIds: [executorId] }), local])
      const current = targetedKeyOf(this.#generation, this.#deps.runtimes.live?.()?.get(executorId))
      if (sameTargetedKey(key, current)) return this.#merge(executorId, listings, runtime, key, seq)
      if (this.#last !== undefined && sameTargetedKey(this.#mergedTarget.get(executorId), current)) return this.#last.probe
      return this.#probeTargeted(executorId)
    })().finally(() => { if (this.#targeted.get(executorId)?.run === run) this.#targeted.delete(executorId); this.#deps.onProbeState?.() })
    this.#targeted.set(executorId, { key, run })
    this.#deps.onProbeState?.()
    return run
  }

  /** 定向结论并入最近 / 已验证探测（只替换该执行器；它已不在册则移除）。已验证探测的时刻不变（它代表最近一次完整探测）。 */
  #merge(executorId: string, listings: ProbeResult['listings'], runtime: ProbeResult['runtime'], key: TargetedKey, seq: number): ProbeResult {
    const last = this.#last!
    // F054-CODE-006：新全量可能先结算；旧定向不得写回目录、已验证时刻或派工预检。
    const { probe: fresh, preserved } = reconcilePrivateCodexProbe(
      { listings, runtime }, this.#codexAuth, seq, new Map([[executorId, key.authRevision]]),
    )
    if (preserved.has(executorId)) return last.probe
    if (!fresh.runtime.adapters.some(a => a.executorId === executorId)) this.#codexAuth.delete(executorId)
    const merged = mergeTargeted(last.probe, executorId, fresh)
    this.#absorb(merged)
    this.#mergedTarget.set(executorId, key)
    this.#last = { at: last.at, probe: merged }
    if (this.#lastVerified !== undefined) this.#lastVerified = { at: this.#lastVerified.at, probe: mergeTargeted(this.#lastVerified.probe, executorId, fresh) }
    const at = this.#now()
    for (const a of fresh.runtime.adapters) if (a.executorId === executorId && adapterVerified(a)) this.#verifiedAt.set(executorId, at)
    for (const l of fresh.listings) if (l.descriptor.id === executorId) this.#deps.displayNames.set(executorId, this.#nameOf(l))
    this.#deps.onProbe?.(merged)
    return merged
  }

  /** F050 T019（design §5 通知链）：注册集合变化——移除不在册的执行器与其目录 / 时刻、换代，后台完整重探。@param registered - 在册 id。 */
  invalidate(registered?: readonly string[]): Promise<ProbeResult> | undefined {
    const gone = (id: string): boolean => registered === undefined || !registered.includes(id)
    for (const id of this.#catalogs.keys()) if (gone(id)) this.#catalogs.delete(id)
    for (const id of this.#verifiedAt.keys()) if (gone(id)) this.#verifiedAt.delete(id)
    for (const id of this.#codexAuth.keys()) if (gone(id)) this.#codexAuth.delete(id)
    if (this.#last !== undefined) this.#last = { at: this.#last.at, probe: keepRegistered(this.#last.probe, registered) }
    this.#lastVerified = undefined
    this.#mergedTarget.clear()
    this.#generation++
    this.#probing = undefined // 在途的旧代批次照常结束但不再记入；重建另起一批
    if (this.#last === undefined) return undefined
    return this.probeOnce()
  }

  /** F050-CODE-003：组合名当前用的显示名（探测结束时记下）；原地改名（agy 账号）只换它，不探测、不动目录与 ref。 */
  knownNameOf(executorId: string): string | undefined { return this.#deps.displayNames.get(executorId) }
  rename(executorId: string, name: string): void { this.#deps.displayNames.set(executorId, name) }

  #nameOf(l: ProbeResult['listings'][number]): string {
    return descriptorNameOf(l.descriptor) ?? this.#deps.displayNameOf(l.descriptor.id)
  }

  /** 最近一次探测结论（含带未知的）；从没探测过为 `undefined`。不触发探测。 */
  lastProbe(): ProbeResult | undefined { return this.#last?.probe }

  /** 正在探测（含排队等着重新检查的、定向检查的）。 */
  isProbing(): boolean { return this.#probing !== undefined || this.#fresher !== undefined || this.#targeted.size > 0 }

  /** 结论过了复用时长就在后台刷新一次（运行时工作面进入时；不等）。 */
  refreshIfStale(): void {
    if (!this.#fresh() && this.#fresher === undefined) void this.probeOnce().catch(() => undefined)
  }

  /** 某次探测结论对应的三态组合事实（含观测窗口叠加，与派工路径同一出口）。 */
  combosOfProbe(probe: ProbeResult): readonly ComboFact[] { return this.#combosOf(probe) }

  #track(running: Promise<ProbeResult>): Promise<ProbeResult> {
    const tracked = running.finally(() => { if (this.#probing === tracked) this.#probing = undefined; this.#deps.onProbeState?.() })
    this.#probing = tracked
    this.#deps.onProbeState?.()
    return tracked
  }

  /**
   * 三态组合事实 + 执行器级事实 + 本次是否等过新探测。
   * @param options - `force` 强制探测；`allowStale` 有窗口内已验证结论就不等。
   */
  async read(options: ComboFactsOptions = {}): Promise<ComboFactsRead> {
    const { probe, waited } = await this.#choose(options)
    return { combos: this.#combosOf(probe), executors: executorsOf(probe, this.#catalogs), waited }
  }

  /** 取一份探测结论（`options` 同 {@link read}）：运行时视图与 `executors()` / `combos()` 共用。 */
  probeOf(options: ComboFactsOptions = {}): Promise<{ probe: ProbeResult; waited: boolean }> { return this.#choose(options) }

  /** 某执行器 CLI 当前默认模型的显示名（最近一次已验证目录；F008 FR-009，派工固化组合展示名用）。 */
  cliDefaultLabelOf(executorId: string): string | undefined {
    return this.#catalogs.get(executorId)?.defaultModelLabel
  }

  /** 三态组合事实（含沿用目录的 `unknown` 与离线的 `unavailable`）。 */
  async facts(options: ComboFactsOptions = {}): Promise<readonly ComboFact[]> {
    return (await this.read(options)).combos
  }

  /** 已验证口径（协调载体、档次与 F033 之前的读取方）：只含本次已验证目录里的可用组合。 */
  async verified(options: ComboFactsOptions = {}): Promise<readonly ComboFact[]> {
    return (await this.facts(options)).filter(c => c.availability === 'available')
  }

  /**
   * 交付挂协作元信息：在首响路径上，有旧结论就用旧的并在后台刷新，只有从没探测过才等。含可用与未知的组合（未知的在快照里
   * 标 `availability = unknown` + 原因，F033 T052），不含确定性离线的。
   */
  async delivery(): Promise<readonly ComboFact[]> {
    const last = this.#last
    const selectable = (probe: ProbeResult) => this.#combosOf(probe).filter(c => c.availability !== 'unavailable')
    if (last === undefined) return selectable(await this.probeOnce())
    if (!this.#fresh()) void this.probeOnce().catch(() => undefined)
    return selectable(last.probe)
  }

  /**
   * @ 清单：在线执行器 × 可用模型 × 深度（BUG-20260929003），外加沿用上次已验证目录的组合（标 `catalogStale`）。
   * 离线执行器不进清单。每个模型**先**出无 `effort` 的「默认深度」变体（ref 与修复前一致，静默失效 #8），再按 CLI 顺序出各深度。
   */
  options(probe: ProbeResult): ComboOption[] {
    return this.#combosOf(probe).filter(c => c.availability !== 'unavailable').map(c => optionOf(c))
  }

  /**
   * F033 FR-006：新建任务弹窗的列表——三态组合（含不可用的，弹窗置灰写原因）+ 执行器级事实。缺省 `allowStale` 10 分钟：
   * 有最近已验证结论立即返回、后台刷新；从没探测过才等一次探测。
   */
  async startOptions(options: ComboFactsOptions = { allowStale: 600_000 }): Promise<StartOptions> {
    const { probe } = await this.#choose(options)
    const auth = new Map(probe.runtime.adapters.map(adapter => [adapter.executorId, adapter.auth]))
    return {
      options: this.#combosOf(probe).map(c => optionOf(c)),
      executors: executorsOf(probe, this.#catalogs).map(e => {
        const account = auth.get(e.executorId)
        return { executorId: e.executorId, displayName: this.knownNameOf(e.executorId) ?? this.#deps.displayNameOf(e.executorId),
          state: e.state, ...(e.reason === undefined ? {} : { reason: e.reason }), ...(account === undefined ? {} : { auth: account }) }
      }),
    }
  }

  async #choose(options: ComboFactsOptions): Promise<{ probe: ProbeResult; waited: boolean }> {
    if (options.force !== true && options.allowStale !== undefined && options.executors !== undefined && options.executors.length > 0) {
      // F033-CODE-009：只看所涉执行器各自的已验证时刻——别的执行器持续未知，不该让这次判定每次都等一轮完整探测。
      // 返回最近一次探测：所涉执行器在其中要么已验证，要么未知（沿用上次目录记 unknown，不拒绝）；将要拒绝时由调用方强制重探。
      const last = this.#last
      const within = (id: string): boolean => { const at = this.#verifiedAt.get(id); return at !== undefined && this.#now() - at <= options.allowStale! }
      if (last !== undefined && options.executors.every(within)) {
        if (!options.executors.every(id => this.#freshFor(id))) void this.probeOnce().catch(() => undefined)
        return { probe: last.probe, waited: false }
      }
      // F050：定向检查之后各执行器的已验证时刻不再一致，「最近一次完整探测还新鲜」不代表所涉执行器新鲜——所涉执行器超过 allowStale 就等一次探测。
      return { probe: await this.probeOnce(), waited: true }
    }
    if (options.force !== true) {
      const verified = this.#lastVerified
      if (options.allowStale !== undefined && verified !== undefined && this.#now() - verified.at <= options.allowStale) {
        if (!this.#fresh()) void this.probeOnce().catch(() => undefined)
        return { probe: overlayPrivateCodexAuth(verified.probe, this.#codexAuth), waited: false }
      }
      if (this.#fresh()) return { probe: overlayPrivateCodexAuth(verified!.probe, this.#codexAuth), waited: false }
    }
    return { probe: await this.probeOnce(), waited: true }
  }

  #freshFor(executorId: string): boolean {
    const at = this.#verifiedAt.get(executorId)
    return at !== undefined && this.#now() - at < (this.#deps.ttlMs ?? COMBO_FACTS_TTL_MS)
  }

  #fresh(): boolean {
    return this.#lastVerified !== undefined && this.#now() - this.#lastVerified.at < (this.#deps.ttlMs ?? COMBO_FACTS_TTL_MS)
  }

  async #probe(fresh: boolean): Promise<ProbeResult> {
    const gen = this.#generation
    const seq = ++this.#probeSeq
    const startedRevs = snapshotCodexRevs(this.#deps.runtimes.live?.())
    let listings: ProbeResult['listings'] | undefined
    let runtime: ProbeResult['runtime'] | undefined
    // 重新检查先起运行时信息：它带 force，同步登记进注册表的在途探测，`list()` 随后并入同一次（能力位与额度读数同源）。
    const partial = new Map<string, PartialAdapter>()
    const opts: RuntimeReadOptions = { ...(fresh ? { force: true } : {}), onAdapter: (info, listing) => { partial.set(info.executorId, { info, listing }) } }
    const local = fresh ? this.#deps.runtimes.local(opts) : undefined
    const listed = this.#deps.executors.list().then(l => { listings = l; return l })
    const all = Promise.all([listed, (local ?? this.#deps.runtimes.local(opts)).then(r => { runtime = r; return r })])
    const totalMs = this.#deps.totalTimeoutMs ?? PROBE_TOTAL_TIMEOUT_MS
    let timer: ReturnType<typeof setTimeout> | undefined
    const capped = Symbol('capped')
    const cap = new Promise<typeof capped>(resolve => { timer = setTimeout(() => { resolve(capped) }, totalMs) })
    try {
      const outcome = await Promise.race([all, cap])
      // F050-CODE-002：开始于旧代的批次作废——等待方转去等当前代的批次，不拿已失效的目录做判定
      if (outcome !== capped) return gen === this.#generation ? this.#settle({ listings: outcome[0], runtime: outcome[1] }, true, gen, seq, startedRevs) : this.probeOnce()
    } finally {
      clearTimeout(timer)
    }
    // 总上限到了：晚到的结论照常记入已验证目录（不改本次返回的结果，也不让旧修订覆盖较新目录）。
    void all.then(([l, r]) => { if (gen === this.#generation) this.#absorb(reconcilePrivateCodexProbe({ listings: l, runtime: r }, this.#codexAuth, seq, startedRevs, false).probe) }, () => undefined)
    if (gen !== this.#generation) return this.probeOnce()
    return this.#settle(partialProbe(listings, runtime, this.#last?.probe, `状态未知：探测总上限（${String(totalMs)}ms）内未返回`, this.#now(), partial), false, gen, seq, startedRevs)
  }

  #settle(probe: ProbeResult, complete: boolean, gen: number, seq: number, startedRevs: ReadonlyMap<string, number | undefined>): ProbeResult {
    if (gen !== this.#generation) return probe
    const { probe: settled, preserved } = reconcilePrivateCodexProbe(probe, this.#codexAuth, seq, startedRevs)
    this.#absorb(settled)
    const at = this.#now()
    this.#last = { at, probe: settled }
    if (isVerified(settled)) this.#lastVerified = { at, probe: settled }
    for (const a of settled.runtime.adapters) if (!preserved.has(a.executorId) && adapterVerified(a)) this.#verifiedAt.set(a.executorId, at)
    if (complete || settled.runtime.adapters.some(a => a.codexAccount !== undefined || isPrivateCodexExecutor(a.executorId))) {
      for (const l of settled.listings) this.#deps.displayNames.set(l.descriptor.id, this.#nameOf(l))
      this.#deps.onProbe?.(settled)
    }
    return settled
  }

  /** 记入本次已验证的目录（按执行器，进程内）。 */
  #absorb(probe: ProbeResult): void {
    for (const a of probe.runtime.adapters) {
      if (a.stateUnknown === true || catalogStateOf(a).state !== 'verified' || a.availableModels === undefined) continue
      if (codexAccountReason(a.executorId, a.codexAccount, this.#now()) !== undefined) continue
      // F033-CODE-020：默认模型一并保存——目录未刷新时沿用的组合仍标 CLI 默认、仍排在最前。
      this.#catalogs.set(a.executorId, catalogOf(a, a.availableModels))
    }
  }

  #combosOf(probe: ProbeResult): ComboFact[] {
    return buildComboFacts({
      probe, catalogs: this.#catalogs, limits: this.#deps.observedLimits?.() ?? [],
      live: this.#deps.runtimes.live?.(), now: this.#now(),
      displayNames: this.#deps.displayNames, displayNameOf: this.#deps.displayNameOf,
    })
  }
}
