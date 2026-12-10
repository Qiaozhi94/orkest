/**
 * F050（design §5「定向重新检查」「注册集合变化的通知链」）——组合事实里按执行器合并 / 裁剪探测结论的纯函数，与描述符显示名的取法。
 * 不碰缓存、不触发探测：`ComboFactsSource` 用它们把一次定向检查并入最近结论、把已移除的执行器从结论里拿掉。
 */
import { isPrivateCodexExecutor } from '@qiaozhi/orkest-contracts'
import type { AdapterRuntimeInfo, ExecutorListing } from '@qiaozhi/orkest-contracts'

import type { ProbeResult } from './combo-facts.ts'

/**
 * 注册描述符自报的显示名（agy 账号「agy（工作号）」）；没给、为空或就是 id 时返回 `undefined`，由调用方退回内置表（F050 T016）。
 * @param descriptor - 执行器描述符。
 */
export function descriptorNameOf(descriptor: { readonly id: string; readonly displayName?: string }): string | undefined {
  const own = descriptor.displayName?.trim()
  return own === undefined || own === '' || own === descriptor.id ? undefined : own
}

function swap<T>(items: readonly T[], idOf: (t: T) => string, executorId: string, next: T | undefined): T[] {
  if (next === undefined) return items.filter(t => idOf(t) !== executorId)
  const at = items.findIndex(t => idOf(t) === executorId)
  return at < 0 ? [...items, next] : items.map((t, i) => i === at ? next : t)
}

/**
 * 一次定向检查的结论并入某份探测：只替换该执行器的 listing 与运行时条目（它已不在册则移除），其余原样。
 * @param base - 原探测结论。
 * @param executorId - 定向检查的执行器。
 * @param fresh - 定向检查拿到的 listings 与运行时信息。
 */
export function mergeTargeted(base: ProbeResult, executorId: string, fresh: ProbeResult): ProbeResult {
  return {
    listings: swap(base.listings, l => l.descriptor.id, executorId, fresh.listings.find(l => l.descriptor.id === executorId)),
    runtime: { ...base.runtime, adapters: swap(base.runtime.adapters, a => a.executorId, executorId, fresh.runtime.adapters.find(a => a.executorId === executorId)) },
  }
}

/**
 * 只留在册的执行器（`registered` 缺省 = 不知道在册集合，原样返回）。
 * @param probe - 探测结论。
 * @param registered - 当前在册的执行器 id。
 */
export function keepRegistered(probe: ProbeResult, registered: readonly string[] | undefined): ProbeResult {
  if (registered === undefined) return probe
  return {
    listings: probe.listings.filter(l => registered.includes(l.descriptor.id)),
    runtime: { ...probe.runtime, adapters: probe.runtime.adapters.filter(a => registered.includes(a.executorId)) },
  }
}

/**
 * 总上限截断时的部分结论（F033 FR-016）：已返回的照用；运行时信息没回来的执行器一律记状态未知。
 * @param listings - 已返回的 listings（没回来为 undefined，退回上次）。
 * @param runtime - 已返回的运行时信息。
 * @param last - 上一次探测结论。
 * @param reason - 状态未知的原因。
 * @param at - 观测时刻。
 */
export type PartialAdapter = { readonly info: AdapterRuntimeInfo; readonly listing: ExecutorListing }

export function partialProbe(listings: ProbeResult['listings'] | undefined, runtime: ProbeResult['runtime'] | undefined, last: ProbeResult | undefined, reason: string, at: number = Date.now(), partial: ReadonlyMap<string, PartialAdapter> = new Map()): ProbeResult {
  const known = listings ?? [...new Map([...(last?.listings ?? []), ...[...partial.values()].map(entry => entry.listing)].map(l => [l.descriptor.id, l])).values()]
  if (runtime !== undefined) return { listings: known, runtime }
  const ids = [...new Set([...known.map(l => l.descriptor.id), ...(listings === undefined ? last?.runtime.adapters.map(a => a.executorId) ?? [] : [])])]
  return {
    listings: known,
    runtime: {
      runtimeId: 'local', hostname: last?.runtime.hostname ?? 'unknown', kind: 'local', state: 'online', observedAt: at,
      adapters: ids.map((executorId): AdapterRuntimeInfo => {
        const hit = partial.get(executorId)?.info
        if (hit !== undefined) return hit
        const reg = last?.runtime.adapters.find(a => a.executorId === executorId)?.registration
        return { executorId, runtimeId: 'local', state: 'offline', stateUnknown: true, reason, observedAt: at, ...(reg === undefined ? {} : { registration: reg }) }
      }),
    },
  }
}

/** F054-CODE-003 / 005：按账号记录私有 Codex 最近一次生效的运行时认证事实及其探测序号。 */
export interface RecordedCodexAuth {
  readonly info: AdapterRuntimeInfo
  readonly listing?: ExecutorListing
  readonly seq: number
}

export function snapshotCodexRevs(live: ReadonlyMap<string, { readonly registration?: number; readonly codexAuthRevision?: number }> | undefined): ReadonlyMap<string, number | undefined> {
  const out = new Map<string, number | undefined>()
  if (live === undefined) return out
  for (const [id, facts] of live) if (isPrivateCodexExecutor(id)) out.set(id, facts.codexAuthRevision)
  return out
}

function isStaleCodexAdapter(prev: RecordedCodexAuth | undefined, next: AdapterRuntimeInfo, seq: number, startedRev: number | undefined): boolean {
  if (prev === undefined) return false
  if (prev.info.registration !== undefined && next.registration !== undefined && prev.info.registration !== next.registration) return false
  const prevRev = prev.info.codexAuthRevision
  const nextRev = next.codexAuthRevision ?? startedRev
  if (prevRev !== undefined && nextRev !== undefined) {
    if (nextRev < prevRev) return true
    if (nextRev > prevRev) return false
  }
  return seq < prev.seq
}

/**
 * F054-CODE-005：按账号合并全量与定向私有 Codex 事实。
 * 较旧批次（更低认证修订，或同修订下启动更早，含总截止缺修订号的合成占位条目）不得覆盖已落盘的较新结果。
 */
export function reconcilePrivateCodexProbe(
  probe: ProbeResult,
  latest: Map<string, RecordedCodexAuth>,
  seq: number,
  startedRevs?: ReadonlyMap<string, number | undefined>,
  record = true,
): { readonly probe: ProbeResult; readonly preserved: ReadonlySet<string> } {
  const preserved = new Set<string>()
  let listings = probe.listings
  let changed = false
  const adapters = probe.runtime.adapters.map(a => {
    if (!isPrivateCodexExecutor(a.executorId)) return a
    const prev = latest.get(a.executorId)
    if (isStaleCodexAdapter(prev, a, seq, startedRevs?.get(a.executorId))) {
      preserved.add(a.executorId)
      changed = true
      if (prev!.listing !== undefined) listings = swap(listings, l => l.descriptor.id, a.executorId, prev!.listing)
      return prev!.info
    }
    if (record) {
      const item = probe.listings.find(l => l.descriptor.id === a.executorId)
      latest.set(a.executorId, { info: a, ...(item === undefined ? {} : { listing: item }), seq })
    }
    return a
  })
  return { probe: changed ? { listings, runtime: { ...probe.runtime, adapters } } : probe, preserved }
}

/** F054-CODE-003：复用历史已验证探测时，用各私有 Codex 账号最新认证结论覆盖对应条目（模型目录仍可从 `#catalogs` 沿用显示）。 */
export function overlayPrivateCodexAuth(probe: ProbeResult, latest: ReadonlyMap<string, RecordedCodexAuth>): ProbeResult {
  if (latest.size === 0 || !probe.runtime.adapters.some(a => isPrivateCodexExecutor(a.executorId) && latest.has(a.executorId))) return probe
  return {
    ...probe,
    runtime: { ...probe.runtime, adapters: probe.runtime.adapters.map(a => isPrivateCodexExecutor(a.executorId) ? (latest.get(a.executorId)?.info ?? a) : a) },
  }
}

/** F054-CODE-004：定向重查的合流与落盘键（集合代次 + 实例注册号 + 私有 Codex 认证修订）。 */
export interface TargetedKey {
  readonly gen: number
  readonly registration: number | undefined
  readonly authRevision: number | undefined
}

export function targetedKeyOf(gen: number, live?: { readonly registration?: number; readonly codexAuthRevision?: number }): TargetedKey {
  return { gen, registration: live?.registration, authRevision: live?.codexAuthRevision }
}

export function sameTargetedKey(a: TargetedKey | undefined, b: TargetedKey): boolean {
  return a !== undefined && a.gen === b.gen && a.registration === b.registration && a.authRevision === b.authRevision
}
