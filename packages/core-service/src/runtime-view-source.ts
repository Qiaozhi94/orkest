/**
 * F014 T019（spec IR-001 / FR-017 / NFR-001 / DR-001 / DR-002；design §4、§5「推送触发」）——运行时视图的取数与推送。
 *
 * 只取数，汇总在 `core-domain/runtime-view.ts`。首屏不等探测：有结论用最近结论并在后台刷新，从没探测过返回空执行器 + `probing`。
 * 慢读数（快照库占用、原生路由、成员用量）各自后台刷新、带复用时长，首次读有界等待，不拖住首屏；缓存只在进程内，不写存储。
 */
import { hostname as osHostname } from 'node:os'

import { normalizeNativeRef } from '@qiaozhi/orkest-contracts'
import type { ExecutorId, RuntimeLiveFacts } from '@qiaozhi/orkest-contracts'
import { runtimeViewOf } from '@qiaozhi/orkest-core-domain'
import type { ComboTier, Dispatch, ExecutionRef, Room, RoomParticipant, RuntimeMemberUsage, RuntimeView, RuntimeViewInput } from '@qiaozhi/orkest-core-domain'

import { descriptorNameOf } from './combo-facts-merge.ts'
import type { ComboFactsSource, ProbeResult } from './combo-facts.ts'
import type { NativeCarrier } from './coordinator-call.ts'
import { nativeRefOf } from './coordinator-call.ts'
import { memberUsageOf } from './member-usage.ts'

/** 慢读数的复用时长（进入页面时过期才重读）。 */
export const RUNTIME_SLOW_READ_TTL_MS = 60_000
/** 首屏为慢读数最多等多久（NFR-001：页面 1 秒内出现）。 */
export const RUNTIME_FIRST_READ_WAIT_MS = 300
/** BUG-20261217001：活跃 watchRuntime 订阅期间按周期检查过期并后台重探（默认 5 分钟；0 = 关闭）。 */
export const RUNTIME_WATCH_REFRESH_MS = 5 * 60_000

type StoreTables = { rooms: Room; dispatches: Dispatch; executions: ExecutionRef; combo_tiers: ComboTier; participants: RoomParticipant }

export interface RuntimeViewSourceDeps {
  readonly facts: Pick<ComboFactsSource, 'lastProbe' | 'isProbing' | 'probeOnce' | 'probeFresh' | 'refreshIfStale' | 'combosOfProbe'> & Partial<Pick<ComboFactsSource, 'invalidate' | 'knownNameOf' | 'rename'>>
  readonly store: { list<K extends keyof StoreTables>(table: K): readonly StoreTables[K][] } | { list(table: string): readonly never[] }
  readonly displayNameOf: (executorId: string) => string
  readonly snapshotRoot: string
  /** 快照库占用（字节）；读不出为 `undefined`。 */
  readonly storeBytes: () => Promise<number | undefined>
  readonly readSessionEvents: (sessionId: string) => Promise<readonly unknown[]>
  readonly llm?: NativeCarrier
  /** Orkest 设置 `coordinator.defaultCarrier`（volatile，每次快照现取）；设了就是生效的缺省协调载体。 */
  readonly defaultCarrier?: () => string | undefined
  readonly hostname?: string
  readonly live?: () => ReadonlyMap<ExecutorId, RuntimeLiveFacts>
  readonly subscribeRuntime?: (listener: (executorId?: string) => void) => () => void
  readonly now?: () => number
  readonly firstReadWaitMs?: number
  /** BUG-20261217001：活跃订阅期间后台刷新的间隔（毫秒，缺省 {@link RUNTIME_WATCH_REFRESH_MS}；0 = 关闭）。 */
  readonly watchRefreshMs?: number
}

/** 带复用时长的后台读数：过期才重读、并发合流；读完调 `onDone`。 */
class SlowRead<T> {
  #value: T | undefined
  #at: number | undefined
  #running: Promise<void> | undefined
  readonly #read: () => Promise<T>
  readonly #onDone: () => void
  readonly #now: () => number
  constructor(read: () => Promise<T>, onDone: () => void, now: () => number) {
    this.#read = read
    this.#onDone = onDone
    this.#now = now
  }
  get value(): T | undefined { return this.#value }
  /** 读过至少一次。 */
  get known(): boolean { return this.#at !== undefined }
  /** 过期就起一次（不等），返回进行中的读取；没在读返回 `undefined`。 */
  refresh(force = false): Promise<void> | undefined {
    if (this.#running === undefined && (force || this.#at === undefined || this.#now() - this.#at >= RUNTIME_SLOW_READ_TTL_MS)) {
      this.#running = this.#read().then(v => { this.#value = v }, () => { this.#value = undefined }).finally(() => { this.#at = this.#now(); this.#running = undefined; this.#onDone() })
    }
    return this.#running
  }
}

interface NativeFacts { readonly available: boolean; readonly defaultRoute?: string; readonly defaultRouteSource?: 'orkest' | 'dsh'; readonly routes: readonly { readonly comboRef: string; readonly label: string }[]; readonly unlisted: readonly string[] }

export class RuntimeViewSource {
  readonly #deps: RuntimeViewSourceDeps
  readonly #listeners = new Set<() => void>()
  readonly #bytes: SlowRead<number | undefined>
  readonly #native: SlowRead<NativeFacts>
  readonly #usage: SlowRead<ReadonlyMap<string, RuntimeMemberUsage>>
  #rechecking: Promise<RuntimeView> | undefined
  /** F050 T019：注册集合 / 显示名变化后的重建（视图读取等它结束，免得拿到被移除执行器的旧清单）。 */
  #rebuilding: Promise<unknown> | undefined
  /** 收到运行时变化、还没判定要不要重建（判定放到微任务里，不在通知的同步路径上起探测）。 */
  #runtimeDirty = false
  /** F050-CODE-006：上次判定时各执行器的适配器实例号（实时事实的 `registration`）。 */
  #instances = new Map<string, number | undefined>()
  readonly #unsubRuntime: (() => void) | undefined
  #refreshTimer: ReturnType<typeof setInterval> | undefined

  constructor(deps: RuntimeViewSourceDeps) {
    this.#deps = deps
    const now = deps.now ?? Date.now
    const done = (): void => { this.notify() }
    this.#bytes = new SlowRead(() => deps.storeBytes(), done, now)
    this.#native = new SlowRead(() => this.#readNative(), done, now)
    this.#usage = new SlowRead(() => this.#readUsage(), done, now)
    this.#instances = new Map([...(deps.live?.() ?? new Map()).entries()].map(([id, f]) => [id, f.registration]))
    this.#unsubRuntime = deps.subscribeRuntime?.(executorId => {
      if (executorId !== undefined) {
        queueMicrotask(() => { void this.recheck(executorId).catch(() => undefined) })
        done()
        return
      }
      this.#runtimeDirty = true
      queueMicrotask(() => { this.#onRuntimeChange() })
      done()
    })
  }

  /**
   * F050 T019（design §5「注册集合变化的通知链」）：运行时变化里辨出注册集合或显示名变了（成员活动不算），让组合事实失效并重建清单。
   * 判定只读不探测的实时事实（`live()` 的键与显示名）；没有实时事实时无从分辨，按变了处理。
   */
  #onRuntimeChange(): void {
    if (!this.#runtimeDirty) return
    this.#runtimeDirty = false
    const facts = this.#deps.facts
    if (facts.invalidate === undefined) return
    const probe = facts.lastProbe()
    const live = this.#deps.live?.()
    // F050-CODE-007：首次探测之前也要更新实例号基准（Core 先于执行器起来），之后的成员活动才不会被当成换代；
    // F050-CODE-008：基准变了（增删、同 id 换代）就换代——在途的首批作废改取新代，没探测过则不起探测
    if (probe === undefined) {
      if (live === undefined) return
      const next = new Map([...live.entries()].map(([id, f]) => [id, f.registration]))
      const changed = next.size !== this.#instances.size || [...next].some(([id, reg]) => !this.#instances.has(id) || this.#instances.get(id) !== reg)
      this.#instances = next
      if (changed) facts.invalidate([...next.keys()])
      return
    }
    if (live !== undefined) {
      const ids = [...live.keys()]
      const known = probe.listings.map(l => l.descriptor.id)
      const sameSet = ids.length === known.length && ids.every(id => known.includes(id))
      // F050-CODE-003：改名是原地换描述符显示名——listing 与 live 引用同一个描述符，比的是组合名当前用的那个
      const renamed = ids.flatMap(id => { const name = live.get(id)?.displayName; const known = facts.knownNameOf?.(id) ?? this.#nameOf(id); return name !== undefined && name !== id && name !== known ? [[id, name] as const] : [] })
      // F050-CODE-006：同 id 换了适配器对象（合并的删后加回）不是改名，必须换代重建
      // F050-CODE-007：基准在每条路径都随 live 更新，唯一的守卫就是它；基准里没有的 id 按换代处理（保守）
      const replaced = ids.some(id => this.#instances.get(id) !== live.get(id)?.registration)
      this.#instances = new Map(ids.map(id => [id, live.get(id)?.registration]))
      if (sameSet && !replaced && renamed.length === 0) return
      if (sameSet && !replaced && facts.rename !== undefined) { for (const [id, name] of renamed) facts.rename(id, name); return }
      this.#rebuild(facts.invalidate(ids))
      return
    }
    this.#rebuild(facts.invalidate())
  }

  #rebuild(running: Promise<unknown> | undefined): void {
    if (running === undefined) return
    const tracked: Promise<unknown> = running.catch(() => undefined).finally(() => { if (this.#rebuilding === tracked) this.#rebuilding = undefined; this.notify() })
    this.#rebuilding = tracked
  }

  /** 显示名：注册描述符自报的优先（agy 账号），其次 Core 内置表（F050 T016）。 */
  #nameOf(executorId: string): string {
    const listing = this.#deps.facts.lastProbe()?.listings.find(l => l.descriptor.id === executorId)
    return (listing === undefined ? undefined : descriptorNameOf(listing.descriptor)) ?? this.#deps.displayNameOf(executorId)
  }

  /** 变化通知（探测开始 / 结束、慢读数读完、实时事实变化）。活跃订阅期间按周期触发过期刷新（BUG-20261217001）。 */
  onChange(listener: () => void): () => void {
    this.#listeners.add(listener)
    this.#ensureWatchRefresh()
    return () => {
      this.#listeners.delete(listener)
      if (this.#listeners.size === 0) this.#stopWatchRefresh()
    }
  }

  notify(): void { for (const l of this.#listeners) l() }

  /** 进入运行时工作面：过期的结论与慢读数在后台刷新，慢读数首次读有界等待。 */
  async view(): Promise<RuntimeView> {
    this.#onRuntimeChange()
    if (this.#rebuilding !== undefined) await this.#rebuilding
    if (this.#deps.facts.lastProbe() === undefined) void this.#deps.facts.probeOnce().catch(() => undefined)
    else this.#deps.facts.refreshIfStale()
    await this.#settleSlowReads()
    return this.snapshot()
  }

  /** 推送用：不触发探测（否则「结论未验证 → 探测 → 推送 → 再探测」成环）。 */
  snapshot(): RuntimeView {
    const facts = this.#deps.facts
    const probe = facts.lastProbe()
    const store = this.#deps.store as { list(table: string): readonly unknown[] }
    const input: RuntimeViewInput = {
      runtime: this.#runtimeOf(probe),
      listings: probe?.listings ?? [],
      displayNameOf: id => this.#nameOf(id),
      combos: probe === undefined ? [] : facts.combosOfProbe(probe),
      tiers: store.list('combo_tiers') as readonly ComboTier[],
      rooms: store.list('rooms') as readonly Room[],
      dispatches: store.list('dispatches') as readonly Dispatch[],
      executions: store.list('executions') as readonly ExecutionRef[],
      participants: store.list('participants') as readonly RoomParticipant[],
      native: this.#nativeWithCarrier(this.#native.value ?? { available: this.#deps.llm?.available?.() ?? false, routes: [], unlisted: [] }),
      snapshotStore: this.#storeFact(),
      probing: facts.isProbing() || probe === undefined,
      ...(this.#usage.value === undefined ? {} : { memberUsage: this.#usage.value }),
    }
    return runtimeViewOf(input)
  }

  /**
   * 「重新检查」：穿透复用时长与额度缓存，进行中再调用合流；期间视图保留旧结论并标 `probing`（FR-017）。
   * F050 T020：带执行器 id 只检查它（其它执行器的读数与探测时间不变），不刷新慢读数；无参（概览）仍全量。
   */
  recheck(executorId?: string): Promise<RuntimeView> {
    if (executorId !== undefined) return this.#deps.facts.probeFresh(executorId).catch(() => undefined).then(() => this.snapshot())
    this.#rechecking ??= (async () => {
      this.#bytes.refresh(true); this.#native.refresh(true); this.#usage.refresh(true)
      await this.#deps.facts.probeFresh().catch(() => undefined)
      return this.snapshot()
    })().finally(() => { this.#rechecking = undefined })
    return this.#rechecking
  }

  close(): void {
    this.#stopWatchRefresh()
    this.#unsubRuntime?.()
    this.#listeners.clear()
  }

  #ensureWatchRefresh(): void {
    if (this.#refreshTimer !== undefined || this.#listeners.size === 0) return
    const ms = this.#deps.watchRefreshMs ?? RUNTIME_WATCH_REFRESH_MS
    if (ms <= 0) return
    const timer = setInterval(() => { this.#deps.facts.refreshIfStale() }, ms)
    timer.unref?.()
    this.#refreshTimer = timer
  }

  #stopWatchRefresh(): void {
    if (this.#refreshTimer === undefined) return
    clearInterval(this.#refreshTimer)
    this.#refreshTimer = undefined
  }

  #storeFact(): RuntimeViewInput['snapshotStore'] {
    const root = this.#deps.snapshotRoot
    if (!this.#bytes.known) return { root, measuring: true }
    const bytes = this.#bytes.value
    return bytes === undefined ? { root } : { bytes, root }
  }

  async #settleSlowReads(): Promise<void> {
    const pending = [this.#bytes.refresh(), this.#native.refresh(), this.#usage.refresh()].filter(p => p !== undefined)
    if (pending.length === 0) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const limit = new Promise<void>(resolve => { timer = setTimeout(resolve, this.#deps.firstReadWaitMs ?? RUNTIME_FIRST_READ_WAIT_MS) })
    await Promise.race([Promise.all(pending), limit])
    clearTimeout(timer)
  }

  #runtimeOf(probe: ProbeResult | undefined): RuntimeViewInput['runtime'] {
    const live = this.#deps.live?.()
    const base = probe?.runtime
    return {
      runtimeId: base?.runtimeId ?? 'local', hostname: base?.hostname ?? this.#deps.hostname ?? osHostname(), kind: base?.kind ?? 'local', state: base?.state ?? 'online', observedAt: base?.observedAt ?? (this.#deps.now ?? Date.now)(),
      adapters: (base?.adapters ?? []).map(a => ({ ...a, ...live?.get(a.executorId) })),
    }
  }

  /**
   * 生效的缺省协调载体（F041 T018 补，用户 2026-11-10）：与协调调用同一解析顺序（Room 覆盖之外）——Orkest 设置 → dsh 缺省模型。
   * 设置热生效，所以每次快照现取、不进原生慢读数的缓存；旧写法读出即归一（DQ-006）。
   */
  #nativeWithCarrier(native: NativeFacts): NativeFacts {
    const raw = this.#deps.defaultCarrier?.()
    const configured = raw === undefined || raw.trim() === '' ? undefined : normalizeNativeRef(raw.trim())
    if (configured !== undefined) return { ...native, defaultRoute: configured, defaultRouteSource: 'orkest' }
    return native.defaultRoute === undefined ? native : { ...native, defaultRouteSource: 'dsh' }
  }

  async #readNative(): Promise<NativeFacts> {
    const llm = this.#deps.llm
    if (llm === undefined || llm.available?.() === false) return { available: false, routes: [], unlisted: [] }
    const [listing, route] = await Promise.all([llm.routes(), llm.defaultRoute().catch(() => undefined)])
    return {
      available: true, unlisted: listing.unlisted, routes: listing.routes.map(r => ({ comboRef: nativeRefOf(r), label: `${r.provider} · ${r.model}` })),
      ...(route === undefined ? {} : { defaultRoute: nativeRefOf(route) }),
    }
  }

  /** Orkest 成员用量只给报了本机用量的执行器（zcode，FR-012「两个口径」）；读日志慢，所以后台读。 */
  async #readUsage(): Promise<ReadonlyMap<string, RuntimeMemberUsage>> {
    const out = new Map<string, RuntimeMemberUsage>()
    const executions = (this.#deps.store as { list(table: string): readonly unknown[] }).list('executions') as readonly ExecutionRef[]
    const now = (this.#deps.now ?? Date.now)()
    for (const a of this.#deps.facts.lastProbe()?.runtime.adapters ?? []) {
      if (a.localUsage === undefined) continue
      const usage = await memberUsageOf({ executions, readSessionEvents: this.#deps.readSessionEvents }, a.executorId, now)
      if (usage !== undefined) out.set(a.executorId, usage)
    }
    return out
  }
}
