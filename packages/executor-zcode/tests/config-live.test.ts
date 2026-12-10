/**
 * F013 T010（`FR-005`、`IR-003`、`AC-005`）—— zcode 执行器的配置可在 dsh 设置里改、改了现读。
 *
 * - `Config` 是 Schemastery 声明：`binary`、`verifiedRange`、`turnIdleTimeoutMs` 为 volatile；`sessionDbRoot` **非** volatile（#16 的私有库前提不在运行中漂移）；
 * - 下一次探测按新路径解析载体（缓存以当前路径与版本范围为键，改了不等 TTL）；
 * - `effectiveConfig` 是 getter，运行时页每次现取。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { withLive } from '@qiaozhi/orkest-contracts'

import { ZcodeAdapter } from '../src/adapter.ts'
import { apply, Config } from '../src/index.ts'
import { FakeRunner, SHIM, SHIM_FS } from './support/harness.ts'

test('Config：binary / verifiedRange / turnIdleTimeoutMs 为 volatile，sessionDbRoot 不是', () => {
  const set = Config({ binary: SHIM, verifiedRange: '>=3.0.0', turnIdleTimeoutMs: 60_000, sessionDbRoot: '/x' } as never)
  for (const key of ['binary', 'verifiedRange', 'turnIdleTimeoutMs'] as const) assert.equal(typeof (set[key] as { get?: unknown }).get, 'function', key)
  assert.equal(set.sessionDbRoot, '/x')
  assert.throws(() => Config({ turnIdleTimeoutMs: -5 } as never))
  assert.doesNotThrow(() => Config({}))
})

test('下一次探测按新路径解析载体：改成不存在的路径即不可用并写明路径，不退回旧路径', async () => {
  const runner = new FakeRunner()
  let binary: string | undefined = SHIM
  const adapter = new ZcodeAdapter(withLive({
    runner, spawn: () => { throw new Error('不拉起') }, sessionDbRoot: mkdtempSync(join(tmpdir(), 'f013-zcode-')), fs: SHIM_FS, pathEnv: '/opt/node/bin', home: mkdtempSync(join(tmpdir(), 'f013-zcode-home-')),
  }, { binary: () => binary }) as never)
  await adapter.probe().catch(() => undefined)
  binary = '/nope/zcode'
  const probe = await adapter.probe()
  assert.equal(probe.state, 'offline')
  assert.match(JSON.stringify(probe), /\/nope\/zcode/u, '写明新路径')
})

test('effectiveConfig 是 getter：设置改了，运行时页现取到新值', () => {
  let registered: { effectiveConfig?: unknown } | undefined
  let idle = 900_000
  const ctx = { orkestRunner: new FakeRunner(), orkestExecutors: { register: (a: { effectiveConfig?: unknown }) => { registered = a; return () => undefined } }, effect: () => undefined, get: () => undefined }
  apply(ctx as never, { turnIdleTimeoutMs: { get: () => idle }, sessionDbRoot: mkdtempSync(join(tmpdir(), 'f013-zcode-db-')) } as never)
  const items = (): string => JSON.stringify(typeof registered?.effectiveConfig === 'function' ? (registered.effectiveConfig as () => unknown)() : registered?.effectiveConfig)
  assert.match(items(), /900000 毫秒/u)
  idle = 60_000
  assert.match(items(), /60000 毫秒/u)
})

test('拉起复用探测结论的缓存键含 runner 的 cliPaths（它优先于执行器自己的路径）：设置里改了 runner 的路径，下一次拉起即重测', () => {
  const src = readFileSync(new URL('../src/probe.ts', import.meta.url), 'utf8')
  assert.match(src, /#settingsKey\(\): string \{ return `\$\{this\.#o\.runner\.cliPathOverride\?\.\(ZCODE_EXECUTOR_ID\) \?\? ''\}\|/u)
})

