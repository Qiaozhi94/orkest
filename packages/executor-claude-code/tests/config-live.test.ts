/**
 * F013 T010（`FR-005`、`IR-003`、`AC-005`）—— Claude Code 执行器的配置可在 dsh 设置里改、改了现读。
 *
 * - `Config` 是 Schemastery 声明：`cliPath`、`verifiedRange`、`stopEscalationMs` 为 volatile；
 * - 下一次探测的规格用新路径（首选候选）与新版本范围；
 * - `effectiveConfig` 是 getter，运行时页每次现取。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { withLive } from '@qiaozhi/orkest-contracts'

import { createClaudeAdapter } from '../src/adapter.ts'
import { apply, Config } from '../src/index.ts'
import type { ExecutorAdapter } from '../src/index.ts'
import { makeRunner } from './support/harness.ts'

test('Config：cliPath / verifiedRange / stopEscalationMs 为 volatile，坏值当场被拒', () => {
  const set = Config({ cliPath: '/opt/claude', verifiedRange: '>=2.0.0', stopEscalationMs: 5000 } as never)
  for (const key of ['cliPath', 'verifiedRange', 'stopEscalationMs'] as const) assert.equal(typeof (set[key] as { get?: unknown }).get, 'function', key)
  assert.throws(() => Config({ stopEscalationMs: -1 } as never))
  assert.doesNotThrow(() => Config({}))
})

test('下一次探测的规格用新路径与新版本范围', async () => {
  const runner = makeRunner()
  let cliPath: string | undefined = '/a/claude'
  let range: string | undefined
  const adapter = createClaudeAdapter(withLive({ runner }, { cliPath: () => cliPath, verifiedRange: () => range }))
  await adapter.probe()
  cliPath = '/b/claude'
  range = '>=99.0.0'
  await adapter.probe()
  const last = runner.detectSpecs.at(-1)
  assert.equal(last?.binNames[0], '/b/claude', '新路径是首选候选')
  assert.equal(last?.verifiedRange, '>=99.0.0')
})

test('effectiveConfig 是 getter：设置改了，运行时页现取到新值', () => {
  let registered: (ExecutorAdapter & { effectiveConfig?: unknown }) | undefined
  let ms = 10_000
  const ctx = { orkestRunner: makeRunner(), orkestExecutors: { register: (a: ExecutorAdapter) => { registered = a; return () => undefined } }, effect: () => undefined }
  apply(ctx as never, { stopEscalationMs: { get: () => ms } } as never)
  const items = (): string => JSON.stringify(typeof registered?.effectiveConfig === 'function' ? (registered.effectiveConfig as () => unknown)() : registered?.effectiveConfig)
  assert.match(items(), /10000 毫秒/u)
  ms = 3000
  assert.match(items(), /3000 毫秒/u)
})
