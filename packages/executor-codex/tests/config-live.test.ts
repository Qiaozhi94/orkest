/**
 * F013 T010（`FR-005`、`IR-003`、`AC-005`）—— Codex 执行器的配置可在 dsh 设置里改、改了现读。
 *
 * - `Config` 是 Schemastery 声明：`cliPath`、`verifiedRange`、`stopEscalationMs` 为 volatile；
 * - 适配器在下一次探测用新路径与新版本范围（探测缓存以当前路径与范围为键，不等 TTL 过期）；
 * - `effectiveConfig` 是 getter，运行时页每次现取。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { withLive } from '@qiaozhi/orkest-contracts'

import { createCodexAdapter } from '../src/adapter.ts'
import { apply, Config } from '../src/index.ts'
import type { ExecutorAdapter } from '../src/types.ts'
import { FakeRunner } from './support.ts'

test('Config：cliPath / verifiedRange / stopEscalationMs 为 volatile，坏值当场被拒', () => {
  const set = Config({ cliPath: '/opt/codex', verifiedRange: '>=0.150.0', stopEscalationMs: 5000 } as never)
  for (const key of ['cliPath', 'verifiedRange', 'stopEscalationMs'] as const) assert.equal(typeof (set[key] as { get?: unknown }).get, 'function', key)
  assert.throws(() => Config({ stopEscalationMs: -1 } as never))
  assert.throws(() => Config({ cliPath: 3 } as never))
  assert.doesNotThrow(() => Config({}))
})

test('下一次探测用新路径与新版本范围：缓存以当前值为键，改了不等 TTL', async () => {
  const runner = new FakeRunner()
  let cliPath: string | undefined
  let range: string | undefined
  const adapter = createCodexAdapter(withLive({ runner }, { cliPath: () => cliPath, verifiedRange: () => range }))
  await adapter.probe()
  assert.equal(runner.runSpecs.length, 0, '没给路径：走 runner.detect（PATH）')
  cliPath = '/opt/codex-new'
  await adapter.probe()
  assert.deepEqual(runner.runSpecs.map(s => s.argv[0]), ['/opt/codex-new'], '改了路径：下一次探测按新路径跑 --version')
  range = '>=99.0.0'
  const info = await adapter.runtimeInfo(await adapter.probe())
  assert.match(info.versionWarning ?? '', /99/u, '改了版本范围：下一次探测按新范围判')
})

test('effectiveConfig 是 getter：设置改了路径，运行时页现取到新值', () => {
  let registered: (ExecutorAdapter & { effectiveConfig?: unknown }) | undefined
  let path = '/a/codex'
  const ctx = {
    orkestRunner: new FakeRunner(),
    orkestExecutors: { register: (a: ExecutorAdapter) => { if (a.descriptor.id === 'codex') registered = a; return () => undefined } },
    effect: () => undefined,
  }
  apply(ctx as never, { cliPath: { get: () => path } } as never)
  const items = (): unknown => (typeof registered?.effectiveConfig === 'function' ? (registered.effectiveConfig as () => unknown)() : registered?.effectiveConfig)
  assert.match(JSON.stringify(items()), /\/a\/codex/u)
  path = '/b/codex'
  assert.match(JSON.stringify(items()), /\/b\/codex/u)
})

test('复用探测结论的路径（运行时信息、拉起）：改了路径不等 TTL，按新路径重测', async () => {
  const runner = new FakeRunner()
  let cliPath = '/x/codex-1'
  const adapter = createCodexAdapter(withLive({ runner }, { cliPath: () => cliPath }))
  const probe = await adapter.probe()
  cliPath = '/x/codex-2'
  await adapter.runtimeInfo(probe)
  assert.ok(runner.runSpecs.some(s => s.argv[0] === '/x/codex-2'), `缓存以当前路径为键：${JSON.stringify(runner.runSpecs.map(s => s.argv[0]))}`)
})

test('runner 的 cliPaths 改了（优先于执行器自己的路径）：拉起复用的探测结论按新值重测，不等 TTL', async () => {
  const runner = new FakeRunner()
  let override: string | undefined
  ;(runner as unknown as { cliPathOverride: (id: string) => string | undefined }).cliPathOverride = id => (id === 'codex' ? override : undefined)
  const adapter = createCodexAdapter(withLive({ runner }, { cliPath: () => '/x/codex-own' }))
  const probe = await adapter.probe()
  const before = runner.runSpecs.length
  await adapter.runtimeInfo(probe)
  assert.equal(runner.runSpecs.length, before, '没改：复用缓存，不重跑 --version')
  override = '/opt/runner-codex'
  await adapter.runtimeInfo(probe)
  assert.ok(runner.runSpecs.length > before, `runner 的路径改了：重测（${JSON.stringify(runner.runSpecs.map(s => s.argv[0]))}）`)
})

