/**
 * F050 代码检视回归夹具：真实 AdapterRegistry / RuntimeInfoProvider / ComboFactsSource / RuntimeViewSource，配仓库假适配器；不起 CLI。
 * 照检视报告 CURRENT-code-F050 Round 1 的离线复现脚本装配（F050-CODE-002 / 003 / 004）。
 */
import { AdapterRegistry } from '../../executor-shared/src/adapter-registry.ts'
import { RuntimeInfoProvider } from '../../executor-shared/src/runtime.ts'
import { descriptor, fakeAdapter } from '../../executor-shared/tests/support/registry-harness.ts'
import { info } from '../../../tests/support/f050-harness.ts'
import { ComboFactsSource } from '../src/combo-facts.ts'
import { RuntimeViewSource } from '../src/runtime-view-source.ts'

export function agyAdapter(id: string, name: string = id, model = 'old') {
  const a = fakeAdapter({ descriptor: descriptor({ id, displayName: name }), probe: { executorId: id, state: 'online', capabilities: {}, reasons: {}, observedAt: 10 } })
  a.runtimeInfo = async () => info(id, { availableModels: [model] })
  return a
}

/**
 * @param opts.totalTimeoutMs - 组合事实的探测总上限（截断分支用）。
 * @param opts.registerAfterSource - 先建运行时视图源、后注册执行器（启动时 live 为空的时序，CODE-007）。
 * @param opts.skipInitialProbe - 不做首次探测（由用例自己起、可挂在途，CODE-008）。
 */
export async function reviewFixture(opts: { readonly totalTimeoutMs?: number; readonly registerAfterSource?: boolean; readonly skipInitialProbe?: boolean } = {}) {
  const registry = new AdapterRegistry()
  const a = agyAdapter('agy')
  const b = agyAdapter('agy-work', 'agy（旧名）')
  let off: () => void = () => undefined
  const registerBoth = (): void => { registry.register(a); off = registry.register(b) }
  if (opts.registerAfterSource !== true) registerBoth()
  const provider = new RuntimeInfoProvider({ runtimeId: 'local', executors: { adapterIds: () => registry.ids(), adapter: id => registry.adapter(id), probeBounded: (id, o) => registry.probeBounded(id, o), instanceOf: id => registry.instanceOf(id) } })
  registry.onChange(() => { provider.notifyChanged() })
  let localCalls = 0
  const facts = new ComboFactsSource({ executors: { list: o => registry.list(o) }, runtimes: { local: o => { localCalls++; return provider.local(o) } }, displayNames: new Map(), displayNameOf: id => id, ...(opts.totalTimeoutMs === undefined ? {} : { totalTimeoutMs: opts.totalTimeoutMs }) })
  const source = new RuntimeViewSource({ facts, store: { list: () => [] }, displayNameOf: id => id, snapshotRoot: '/tmp/snap', storeBytes: async () => 0, readSessionEvents: async () => [], live: () => provider.live(), subscribeRuntime: l => provider.subscribe(l) })
  if (opts.registerAfterSource === true) { registerBoth(); await new Promise<void>(r => setImmediate(r)) }
  if (opts.skipInitialProbe !== true) await facts.probeOnce()
  return { registry, a, b, off: () => { off() }, provider, facts, source, localCalls: () => localCalls }
}
