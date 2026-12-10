/** F050 Core 集成夹具：真实 ComboFactsSource / RuntimeViewSource，公开服务替身仅记录探测范围。 */
import type { AdapterRuntimeInfo, ExecutorListing, Facts, ViewSource, RuntimeInfo } from './f050-api.ts'
import { info, listing, load } from './f050-harness.ts'

export async function coreHarness() {
  const { ComboFactsSource } = await load<{ ComboFactsSource: new (input: unknown) => Facts }>('packages/core-service/src/combo-facts.ts', ['ComboFactsSource'])
  const { RuntimeViewSource } = await load<{ RuntimeViewSource: new (input: unknown) => ViewSource }>('packages/core-service/src/runtime-view-source.ts', ['RuntimeViewSource'])
  const state = { now: 10, adapters: [info('agy'), info('agy-work')], listings: [listing('agy', 'agy'), listing('agy-work', 'agy（工作号）')] }
  const calls = { local: [] as ({ force?: boolean; executorIds?: string[] } | undefined)[], list: [] as ({ refreshIds?: string[] } | undefined)[] }
  const listeners = new Set<() => void>()
  const facts = new ComboFactsSource({
    now: () => state.now, ttlMs: 60_000, displayNames: new Map(), displayNameOf: (id: string) => id,
    executors: { list: async (o?: { refreshIds?: string[] }): Promise<ExecutorListing[]> => { calls.list.push(o); return [...state.listings] } },
    runtimes: { local: async (o?: { force?: boolean; executorIds?: string[] }): Promise<RuntimeInfo> => {
      calls.local.push(o)
      return { runtimeId: 'local', hostname: '验收机', kind: 'local', state: 'online', observedAt: state.now,
        adapters: state.adapters.filter(a => o?.executorIds === undefined || o.executorIds.includes(a.executorId)) }
    } },
  })
  const source = new RuntimeViewSource({ facts, now: () => state.now, store: { list: () => [] }, displayNameOf: (id: string) => id,
    hostname: '验收机', snapshotRoot: '/snap', readSessionEvents: async () => [], storeBytes: async () => 0,
    subscribeRuntime: (fn: () => void) => { listeners.add(fn); return () => listeners.delete(fn) },
  })
  await facts.probeOnce()
  return { state, calls, facts, source, async changed() { for (const fn of listeners) fn(); await source.view() },
    replace(id: string, extra: Partial<AdapterRuntimeInfo>) { state.adapters = state.adapters.map(a => a.executorId === id ? { ...a, ...extra } : a) } }
}
