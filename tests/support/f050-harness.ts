/** F050 离线夹具：真实临时目录、可控时钟和可控挂起点；不访问用户凭据，不运行 CLI。 */
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import type { AgyApi, Account, AdapterRuntimeInfo, ExecutorListing, RuntimeView, RuntimeExecutorView } from './f050-api.ts'
import type { ExecutorAdapter } from '../../packages/executor-shared/src/types.ts'

export const ROOT = new URL('../../', import.meta.url)
export const PKG = '@qiaozhi/orkest-executor-agy'
export const TODO = (task: string, what: string) => ({ todo: `等 F050 ${task}（${what}）`, timeout: 10_000 })
export async function load<T>(path: string, names: string[] = []): Promise<T> {
  const mod = await import(new URL(path, ROOT).href) as Record<string, unknown>
  assert.ok(names.length > 0, '加载时须声明被测导出')
  for (const name of names) assert.ok(mod[name] !== undefined, `${path} 尚未导出 ${name}（F050）`)
  return mod as T
}
export function temp(t: TestContext, tag = 'fixture'): string {
  const p = mkdtempSync(join(tmpdir(), `f050-${tag}-`))
  t.after(() => { rmSync(p, { recursive: true, force: true }) })
  return p
}
export function privateTree(profileDir: string, id?: string): string {
  const parts = id === undefined ? ['orkest', 'agy-home', '.gemini'] : ['orkest', 'agy-accounts', id, '.gemini']
  let p = profileDir
  for (const part of parts) { p = join(p, part); mkdirSync(p, { recursive: true, mode: 0o700 }); chmodSync(p, 0o700) }
  mkdirSync(join(p, 'antigravity-cli'), { mode: 0o700 })
  return p
}
export function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  const promise = new Promise<T>(r => { resolve = r })
  return { promise, resolve }
}
export async function settle(): Promise<void> { await new Promise<void>(r => setImmediate(r)) }
export const info = (id: string, extra: Partial<AdapterRuntimeInfo> = {}): AdapterRuntimeInfo => ({ executorId: id, runtimeId: 'local', state: 'online', catalog: { state: 'verified' }, availableModels: ['gemini-4-neon'], observedAt: 10, ...extra })
export function listing(id: string, label = id): ExecutorListing {
  return { descriptor: { id, displayName: label, ownerPackage: PKG, protocolFamily: 'acp' }, capabilities: { executorId: id, state: 'online', bits: {} as never, details: [], mismatches: [] } } as ExecutorListing
}
export const exec = (id: string, extra: Partial<RuntimeExecutorView> = {}): RuntimeExecutorView => ({ executorId: id, displayName: id, online: true, protocolFamily: 'acp', capabilities: {}, capabilityReasons: {}, capabilityTable: [], combos: [], inflight: [], observedAt: 10, ...extra })
export const view = (executors: RuntimeExecutorView[]): RuntimeView => ({ machine: { hostname: '验收机', kind: 'local', state: 'online', processCount: 0, recycledCount: 0, snapshotStore: { root: '/snap' } }, native: { available: false, routes: [], unlisted: [] }, executors, probing: false, observedAt: 10 })

/** 插件公开 apply seam，沿用 executor-opencode/config-live 的假 ctx；配置 getter 与 volatile 事件由测试驱动。 */
export async function plugin(t: TestContext, accounts: Account[] = [{ id: 'work', label: '工作号' }]) {
  const api = await load<AgyApi>('packages/executor-agy/src/index.ts', ['apply', 'Config', 'createAgyAdapter'])
  const { FakeAgyRunner } = await import('../../packages/executor-agy/tests/support/fake-agy.ts')
  const runner = new FakeAgyRunner()
  const profileDir = temp(t, 'profile')
  privateTree(profileDir)
  for (const a of accounts) privateTree(profileDir, a.id)
  const registered = new Map<string, ExecutorAdapter>()
  const log: string[] = []
  const warnings: string[] = []
  const listeners = new Map<string, Set<(...args: unknown[]) => unknown>>()
  const disposers: (() => unknown)[] = []
  const state = { accounts, label: '' }
  const ctx = {
    orkestRunner: runner,
    orkestExecutors: {
      register(a: ExecutorAdapter) { registered.set(a.descriptor.id, a); log.push(`注册:${a.descriptor.id}`); return () => { log.push(`注销:${a.descriptor.id}`); if (registered.get(a.descriptor.id) === a) registered.delete(a.descriptor.id) } },
      notifyChanged() { log.push('changed') },
      release() { log.push('释放写所有权') },
    },
    storageDomain: { register: () => ({ get: () => undefined, put: async () => undefined, list: () => [], delete: async () => undefined }) },
    get: (name: string) => name === 'profileContext' ? { dir: profileDir } : undefined,
    logger: Object.assign(() => ({ info() {}, warn: (...v: unknown[]) => warnings.push(v.join(' ')), error() {} }), { info() {}, warn: (...v: unknown[]) => warnings.push(v.join(' ')), error() {} }),
    effect(fn: () => unknown) { const dispose = fn(); if (typeof dispose === 'function') disposers.push(dispose as () => unknown) },
    on(event: string, fn: (...args: unknown[]) => unknown) { const set = listeners.get(event) ?? new Set(); set.add(fn); listeners.set(event, set); return () => set.delete(fn) },
  }
  const config = { accounts: { get: () => state.accounts }, label: { get: () => state.label }, binary: { get: () => undefined } }
  await api.apply(ctx, config)
  t.after(async () => { for (const dispose of disposers) await dispose(); for (const s of runner.spawns) await s.proc.terminate() })
  return { api, runner, registered, log, warnings, profileDir, state, async update(next: Account[], label = state.label) {
    state.accounts = next; state.label = label
    for (const fn of listeners.get('loader/volatile-update') ?? []) await fn(config)
    await settle()
  } }
}

/** Registry / RuntimeInfoProvider 都在用例内动态装配。 */
export async function registryPair() {
  const { fakeAdapter, fakeSession, fakePersistence, descriptor, makeRegistry } = await import('../../packages/executor-shared/tests/support/registry-harness.ts')
  const make = (id: string) => fakeAdapter({ session: fakeSession(id), descriptor: descriptor({ id, ownerPackage: PKG, protocolFamily: 'acp' }), probe: { executorId: id, state: 'online', capabilities: {}, reasons: {}, observedAt: 10 } })
  const a = make('agy'); const b = make('agy-work')
  a.runtimeInfo = async () => info('agy')
  b.runtimeInfo = async () => info('agy-work')
  const persistence = fakePersistence()
  const h = makeRegistry(a, persistence)
  const off = h.registry.register(b)
  return { ...h, a, b, off, make, persistence }
}
