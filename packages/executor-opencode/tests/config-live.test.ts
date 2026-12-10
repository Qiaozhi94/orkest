/**
 * F013 T010（`FR-005`、`IR-003`、`AC-005`）—— OpenCode 执行器的配置可在 dsh 设置里改、改了现读。
 *
 * - `Config` 是 Schemastery 声明：`binary`、`verifiedRange` 为 volatile；`configRoot` **非** volatile（#15 的隔离前提不在运行中漂移）；
 * - 下一次探测 / 拉起用新路径（拉起复用检测的缓存以当前路径与版本范围为键，改了不等 TTL）；
 * - `effectiveConfig` 是 getter，运行时页每次现取。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { withLive } from '@qiaozhi/orkest-contracts'

import { apply, Config } from '../src/index.ts'
import { OpencodeProfile } from '../src/profile.ts'
import { FakeRunner } from './support/fake-runner.ts'

test('Config：binary / verifiedRange 为 volatile，configRoot 不是（设置写不进，运行中不漂移）', () => {
  const set = Config({ binary: '/opt/opencode', verifiedRange: '>=1.18.34 <2.0.0', configRoot: '/x' } as never)
  assert.equal(typeof (set.binary as { get?: unknown }).get, 'function')
  assert.equal(typeof (set.verifiedRange as { get?: unknown }).get, 'function')
  assert.equal(set.configRoot, '/x', 'configRoot 是普通值')
  assert.doesNotThrow(() => Config({}))
})

test('下一次探测用新路径：新路径是首选候选', async () => {
  const runner = new FakeRunner()
  let binary: string | undefined = '/a/opencode'
  const profile = new OpencodeProfile(withLive({ runner, home: '/nonexistent-home' }, { binary: () => binary }))
  await profile.probe().catch(() => undefined)
  binary = '/b/opencode'
  await profile.probe().catch(() => undefined)
  assert.equal(runner.detectSpecs.at(-1)?.binNames[0], '/b/opencode')
})

test('effectiveConfig 是 getter：设置改了，运行时页现取到新值', () => {
  let registered: { effectiveConfig?: unknown } | undefined
  let binary = '/a/opencode'
  const storageDomain = { register: () => ({ get: () => undefined, put: async () => undefined, list: () => [], delete: async () => undefined }) }
  const ctx = { orkestRunner: new FakeRunner(), orkestExecutors: { register: (a: { effectiveConfig?: unknown }) => { registered = a; return () => undefined } }, storageDomain, effect: () => undefined, get: () => undefined }
  apply(ctx as never, { binary: { get: () => binary } } as never)
  const items = (): string => JSON.stringify(typeof registered?.effectiveConfig === 'function' ? (registered.effectiveConfig as () => unknown)() : registered?.effectiveConfig)
  assert.match(items(), /\/a\/opencode/u)
  binary = '/b/opencode'
  assert.match(items(), /\/b\/opencode/u)
})

test('拉起复用探测结论的缓存键含 runner 的 cliPaths（它优先于执行器自己的路径）：设置里改了 runner 的路径，下一次拉起即重测', () => {
  const src = readFileSync(new URL('../src/profile.ts', import.meta.url), 'utf8')
  assert.match(src, /#settingsKey\(\): string \{ return `\$\{this\.#o\.runner\.cliPathOverride\?\.\(OPENCODE_EXECUTOR_ID\) \?\? ''\}\|/u)
})

