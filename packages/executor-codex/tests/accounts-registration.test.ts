/** F054 T003 / FR-001: registration stays stable across volatile account updates. */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { apply, Config } from '../src/index.ts'
import type { CodexPluginContext } from '../src/index.ts'
import type { ExecutorAdapter } from '../src/types.ts'
import { FakeRunner } from './support.ts'

function plugin(config: Config, profileDir: string | undefined = '/profile') {
  const runner = new FakeRunner()
  const adapters = new Map<string, ExecutorAdapter & { effectiveConfig?: () => unknown }>()
  const warnings: string[] = []
  let update: () => void = () => undefined
  let dispose: () => unknown = () => undefined
  const ctx: CodexPluginContext = {
    orkestRunner: runner,
    orkestExecutors: { register(adapter) {
      const id = adapter.descriptor.id
      assert.equal(adapters.has(id), false, `${id} already registered`)
      adapters.set(id, adapter)
      return () => { adapters.delete(id) }
    } },
    get: () => ({ dir: profileDir }),
    on: (_event, listener) => { update = listener },
    effect: callback => { dispose = callback() },
    logger: () => ({ warn: message => { warnings.push(message) } }),
  }
  apply(ctx, config)
  return { adapters, runner, warnings, update: () => update(), dispose: async () => { await dispose() } }
}

test('F054 T003: schema leaves the default account compatible and pre-registers gpt-5x', async () => {
  const h = plugin(Config({}))
  try {
    assert.deepEqual([...h.adapters.values()].map(({ descriptor }) => [descriptor.id, descriptor.displayName]), [
      ['codex', 'gpt-plus'], ['codex-gpt-5x', 'gpt-5x'],
    ])
    assert.equal((await h.adapters.get('codex')!.probe()).state, 'online')
    const extra = h.adapters.get('codex-gpt-5x')!
    assert.match(JSON.stringify(extra.effectiveConfig?.()), /\/profile\/orkest\/codex-accounts\/gpt-5x/u)
  } finally {
    await h.dispose()
  }
  assert.equal(h.adapters.size, 0)
})

test('F054 T003: empty configuration and volatile changes keep unaffected instances', async () => {
  let accounts: readonly string[] = []
  const h = plugin({ accounts: { get: () => accounts } as NonNullable<Config['accounts']> })
  try {
    const normal = h.adapters.get('codex')!
    assert.deepEqual([...h.adapters.keys()], ['codex'])
    accounts = ['work', 'home']
    h.update()
    const work = h.adapters.get('codex-work')!
    const home = h.adapters.get('codex-home')!
    assert.ok(work)
    assert.ok(home)
    accounts = ['home', 'home', 'gpt-plus', '../path']
    h.update()
    assert.deepEqual([...h.adapters.keys()], ['codex', 'codex-home'])
    assert.equal(h.adapters.get('codex'), normal)
    assert.equal(h.adapters.get('codex-home'), home)
    assert.equal(h.warnings.length, 3)
    h.update()
    assert.equal(h.warnings.length, 3)
    accounts = ['home', 'work']
    h.update()
    assert.ok(h.adapters.has('codex-work'))
    assert.notEqual(h.adapters.get('codex-work'), work)
    assert.equal(h.adapters.get('codex-home'), home)
  } finally {
    await h.dispose()
  }
})

test('F054 NFR-001: an extra account with no verified home cannot use the default CLI state', async () => {
  const h = plugin({}, '')
  try {
    const extra = h.adapters.get('codex-gpt-5x')!
    assert.ok(extra)
    const probe = await extra.probe()
    assert.equal(probe.state, 'offline')
    assert.equal((await extra.runtimeInfo(probe)).state, 'offline')
    await assert.rejects(extra.open({ executionId: 'private', workspace: '/work', prompt: 'x' }), { code: 'not_ready' })
    assert.ok(extra.openSealed)
    await assert.rejects(extra.openSealed({ workspace: '/work', prompt: 'x', hostTools: [], onHostToolCall: async () => { throw new Error('unexpected request') } }), { code: 'not_ready' })
    assert.equal(h.runner.spawnSpecs.length, 0)
    assert.equal(h.runner.runSpecs.length, 0)
  } finally {
    await h.dispose()
  }
})
