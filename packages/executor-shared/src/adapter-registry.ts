/**
 * 适配器登记与能力探测（spec FR-001 / AC-003）。
 *
 * 从 `ExecutorRegistry` 里分出来的一块：这里只回答「有哪些适配器、它们**现在**能做什么」，
 * 不碰会话、不碰生命周期。探测先于消费是硬纪律——`register()` 之后立刻 `start()` 若拿到
 * 全 false 的声明位，正常适配器的引导追加会被判成「不支持」。
 */

import { liveValue } from './live.ts'
import type { LiveNumber } from './live.ts'
import {
  ExecutorServiceError,
  executorFailure,
  resolveCapabilities,
  type AdapterProbe,
  type CapabilityBits,
  type ExecutorId,
  type ResolvedCapabilities,
} from '@qiaozhi/orkest-contracts'

import type { ExecutorAdapter, RegisteredAdapter } from './types.ts'

/** 等待单个执行器 `probe()` / `runtimeInfo()` 的缺省上限（F033 FR-016；慢操作在适配器内部，这里只放弃等待）。 */
export const DEFAULT_PROBE_TIMEOUT_MS = 20_000

/**
 * 一次有上限的探测等待的结论（F033 FR-016）：`settled` = 本次拿到了适配器的结论；
 * `unknown` = 超时或抛出非确定性异常，只放弃本次等待——在途探测不取消、不重开，晚到时照常更新最近结论。
 */
export type BoundedProbe =
  | { readonly kind: 'settled'; readonly probe: AdapterProbe }
  | { readonly kind: 'unknown'; readonly reason: string; readonly last?: AdapterProbe }

/** 注册表选项。 */
export interface AdapterRegistryOptions {
  /** 等待单个执行器 `probe()` 的上限（毫秒，缺省 {@link DEFAULT_PROBE_TIMEOUT_MS}）。 */
  readonly probeTimeoutMs?: LiveNumber
}

/** 适配器表：注册、探测、能力查询。 */
export class AdapterRegistry {
  readonly #adapters = new Map<ExecutorId, RegisteredAdapter>()
  readonly #capabilities = new Map<ExecutorId, ResolvedCapabilities>()
  readonly #probed = new Map<ExecutorId, Promise<ResolvedCapabilities | undefined>>()
  /** 每个执行器至多一次在途 `probe()`（single-flight）：并发请求合并到它，超时的等待者不重开。`forced` = 跳过适配器读数缓存的那种。 */
  readonly #inflight = new Map<ExecutorId, { readonly promise: Promise<AdapterProbe>; readonly forced: boolean }>()
  /** 最近一次拿到的探测结论（含超时后晚到的）。 */
  readonly #last = new Map<ExecutorId, AdapterProbe>()
  readonly #log: ((message: string) => void) | undefined
  readonly #timeoutOption: LiveNumber
  /** F050 design §5「注册集合变化的通知链」：注册、注销、同一适配器重新登记（描述符更新）时回调。 */
  readonly #listeners = new Set<() => void>()
  /** F050-CODE-006：适配器对象 → 实例号（同一对象重新登记不变，换对象即新号）。 */
  readonly #instances = new WeakMap<ExecutorAdapter, number>()
  #nextInstance = 1

  /**
   * @param log - 可读日志（探测失败只记日志，不阻塞注册）。
   * @param options - 探测等待上限等。
   */
  constructor(log?: (message: string) => void, options: AdapterRegistryOptions = {}) {
    this.#log = log
    this.#timeoutOption = options.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS // F013 T008：getter 每次探测现读
  }

  /**
   * 注册一个适配器；返回注销函数。注册即异步探测一次（失败不阻塞注册）。每次注册是一个新的注册项（F050 注册代号）：
   * 注销函数只删除**本次**注册项——同 id 删后加回、或同一适配器重新登记（描述符更新）之后，旧的注销函数什么也不做；
   * 探测结论只记入仍是当前注册项的那一次（`#shared`），旧代晚到的结果被丢弃。
   */
  register(adapter: ExecutorAdapter): () => void {
    const id = adapter.descriptor.id
    if (!this.#instances.has(adapter)) this.#instances.set(adapter, this.#nextInstance++)
    const entry: RegisteredAdapter = { adapter, capabilities: adapter.descriptor.capabilities }
    const previous = this.#adapters.get(id)
    if (previous !== undefined && previous.adapter !== adapter) this.#forget(id)
    this.#adapters.set(id, entry)
    this.#capabilities.set(id, resolveCapabilities(adapter.descriptor, previous?.adapter === adapter ? this.#last.get(id) : undefined))
    this.#probed.set(id, this.refresh(id))
    this.#notify()
    return () => {
      if (this.#adapters.get(id) !== entry) return
      this.#adapters.delete(id)
      this.#forget(id)
      this.#notify()
    }
  }

  /**
   * 注册集合或描述符变化时回调（F050 T019）；返回退订函数。
   * @param listener - 回调（同步调用，不得抛）。
   */
  onChange(listener: () => void): () => void {
    this.#listeners.add(listener)
    return () => { this.#listeners.delete(listener) }
  }

  #notify(): void {
    for (const l of this.#listeners) {
      try { l() } catch (error) { this.#log?.(`[orkest] 注册表变化回调出错：${error instanceof Error ? error.message : String(error)}`) }
    }
  }

  #forget(id: ExecutorId): void {
    this.#capabilities.delete(id)
    this.#probed.delete(id)
    this.#inflight.delete(id)
    this.#last.delete(id)
  }

  /** 等首次探测有结果再放行消费（AC-003 在装配层的落点）。 */
  async ensureProbed(executorId: ExecutorId): Promise<void> {
    const pending = this.#probed.get(executorId)
    if (pending !== undefined) await pending
    else await this.refresh(executorId)
  }

  /**
   * 重新探测并缓存合并后的能力位（不抛）。等待有上限：超时或非确定性异常只记日志、沿用当前能力位
   * （上次的结论；从未探测成功则是声明位 + 离线），不把一次抖动当成离线（F033 FR-016）。
   */
  async refresh(executorId: ExecutorId): Promise<ResolvedCapabilities | undefined> {
    const bounded = await this.probeBounded(executorId)
    if (bounded === undefined) return undefined
    if (bounded.kind === 'unknown') this.#log?.(`[orkest] ${executorId} 能力探测没有结论（${bounded.reason}），沿用上次结论`)
    return this.#capabilities.get(executorId)
  }

  /**
   * 有上限地等一次探测（F033 FR-016）：同一执行器的并发请求合并到同一次在途 `probe()`；超过上限只放弃**本次等待**，
   * 返回 `unknown`（带上次结论），不取消、也不重开在途探测。未注册返回 `undefined`。
   * @param executorId - 执行器 id。
   */
  async probeBounded(executorId: ExecutorId, options?: { readonly force?: boolean }): Promise<BoundedProbe | undefined> {
    const entry = this.#adapters.get(executorId)
    if (entry === undefined) return undefined
    const shared = this.#shared(executorId, entry, options?.force === true)
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<BoundedProbe>(resolve => {
      const timeoutMs = liveValue(this.#timeoutOption)
      timer = setTimeout(() => { resolve(this.#unknown(executorId, `探测超时（${String(timeoutMs)}ms）`)) }, timeoutMs)
    })
    try {
      return await Promise.race([
        shared.then(
          (probe): BoundedProbe => ({ kind: 'settled', probe }),
          (error: unknown): BoundedProbe => this.#unknown(executorId, `探测失败（${executorFailure(error).class}：${executorFailure(error).message}）`),
        ),
        timeout,
      ])
    } finally {
      clearTimeout(timer)
    }
  }

  /** 最近一次拿到的探测结论（含超时后晚到的）；不触发探测。 */
  lastProbe(executorId: ExecutorId): AdapterProbe | undefined {
    return this.#last.get(executorId)
  }

  #unknown(executorId: ExecutorId, reason: string): BoundedProbe {
    const last = this.#last.get(executorId)
    return last === undefined ? { kind: 'unknown', reason } : { kind: 'unknown', reason, last }
  }

  /** 取在途探测或起一次新的；结论（含晚到的）记入最近结论与能力位，失败不记（未知结论不进缓存）。 */
  #shared(executorId: ExecutorId, entry: RegisteredAdapter, force = false): Promise<AdapterProbe> {
    const pending = this.#inflight.get(executorId)
    // F050 T020：强制探测并入在途的强制探测（定向与全量「重新检查」同时在途时同 id 只探一次）。
    if (pending !== undefined && (!force || pending.forced)) return pending.promise
    // F014 FR-017：强制探测不并入在途的普通探测（它可能读的是缓存），等它结束再开；随后的普通请求并入这一次。
    const prior = pending?.promise.then(() => undefined, () => undefined) ?? Promise.resolve()
    // F050 T015：探测结论里的执行器 id 一律以注册 id 为准（适配器自报的 id 可能不是它注册的那个）。
    const started = prior.then(() => entry.adapter.probe(force ? { force: true } : undefined)).then(raw => {
      const probe = raw.executorId === executorId ? raw : { ...raw, executorId }
      // 只记入当前注册的那个适配器（同 id 删后加回的旧代结果丢弃；同一适配器重新登记仍算同一个）
      if (this.#adapters.get(executorId)?.adapter === entry.adapter) {
        this.#last.set(executorId, probe)
        this.#capabilities.set(executorId, resolveCapabilities(entry.adapter.descriptor, probe))
      }
      return probe
    })
    const tracked = started.finally(() => {
      if (this.#inflight.get(executorId)?.promise === tracked) this.#inflight.delete(executorId)
    })
    // 等待者都超时离开后在途探测才失败：这里兜住，免得成为未处理的 rejection。
    tracked.catch(() => undefined)
    this.#inflight.set(executorId, { promise: tracked, forced: force })
    return tracked
  }

  /**
   * 列出适配器与生效能力（每次都重新探测：能力以运行时为准）。`sealed` = 适配器实现了封闭执行入口 `openSealed`
   * （F007 FR-011）：只有它为 true 的组合才能当协调载体。
   */
  async list(options?: { readonly refreshIds?: readonly ExecutorId[] }): Promise<readonly { descriptor: ExecutorAdapter['descriptor']; capabilities: ResolvedCapabilities; sealed: boolean }[]> {
    // F050 T020：`refreshIds` 只重探其中的执行器，其余返回已缓存的生效能力、不探测；缺省全量（原行为）。
    const targets = options?.refreshIds === undefined ? [...this.#adapters.keys()] : [...this.#adapters.keys()].filter(id => options.refreshIds!.includes(id))
    await Promise.all(targets.map(id => this.refresh(id)))
    return [...this.#adapters.values()].map(entry => ({
      descriptor: entry.adapter.descriptor,
      capabilities: this.#capabilities.get(entry.adapter.descriptor.id) as ResolvedCapabilities,
      sealed: typeof entry.adapter.openSealed === 'function',
    }))
  }

  /** 单个能力位（置灰用）；未知适配器返回 `undefined`。 */
  capability(executorId: ExecutorId, id: keyof CapabilityBits): boolean | undefined {
    return this.#capabilities.get(executorId)?.bits[id]
  }

  /** 生效能力位（agent 构造时读）。 */
  bits(executorId: ExecutorId): CapabilityBits | undefined {
    return this.#capabilities.get(executorId)?.bits
  }

  /**
   * 探测结果（与上同源、同一次在途探测，供运行时信息服务使用）。没有结论（超时 / 非确定性异常）时退回上次结论；
   * 从未探测成功则抛出——调用方（`RuntimeInfoProvider`）应改用 {@link probeBounded} 区分「未知」。
   */
  async probeOf(executorId: ExecutorId): Promise<AdapterProbe | undefined> {
    const bounded = await this.probeBounded(executorId)
    if (bounded === undefined) return undefined
    if (bounded.kind === 'settled') return bounded.probe
    if (bounded.last !== undefined) return bounded.last
    throw new ExecutorServiceError({ code: 'protocol', message: `${executorId} 状态未知：${bounded.reason}` })
  }

  /** 已注册的适配器 id。 */
  ids(): readonly ExecutorId[] {
    return [...this.#adapters.keys()]
  }

  /** F050-CODE-006：当前注册的适配器实例号（没注册为 undefined）。 */
  instanceOf(executorId: ExecutorId): number | undefined {
    const adapter = this.#adapters.get(executorId)?.adapter
    return adapter === undefined ? undefined : this.#instances.get(adapter)
  }

  /** 取适配器实例。 */
  adapter(executorId: ExecutorId): ExecutorAdapter | undefined {
    return this.#adapters.get(executorId)?.adapter
  }

  /** 取适配器，未注册即结构化拒绝。 */
  require(executorId: ExecutorId): RegisteredAdapter {
    const entry = this.#adapters.get(executorId)
    if (entry === undefined) {
      throw new ExecutorServiceError({ code: 'unsupported', message: `未注册的执行器：${executorId}` })
    }
    return entry
  }
}
