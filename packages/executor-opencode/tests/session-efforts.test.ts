/**
 * F040 T009 / FR-005 —— OpenCode 成员会话回执更新深度缓存（按本次拉起的主版本记，剔除 `default`）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { waitFor } from '../../executor-acp/tests/support/fake-agent.ts'
import { createOpencodeAdapter, memoryEffortStore } from '../src/index.ts'
import { optionsFor } from './support/effort-fixture.ts'
import { FakeRunner } from './support/fake-runner.ts'

test('F040 T009：1.x 成员会话开出、回执带深度 → 缓存（1.x 键）更新', async () => {
  const runner = new FakeRunner()
  runner.onSpawn = proc => { proc.handlers.set('session/new', () => ({ sessionId: 's', configOptions: optionsFor('opencode-go/deepseek-v4.1-flash') })) }
  const store = memoryEffortStore()
  const { adapter } = createOpencodeAdapter({ runner, effortStore: Promise.resolve(store) })
  const session = await adapter.open({ executionId: 'e', workspace: '/w', prompt: 'hi' })
  await waitFor(() => Object.keys(store.efforts(1)).length === 1)
  assert.deepEqual(store.efforts(1), { 'opencode-go/deepseek-v4.1-flash': { efforts: ['none', 'minimal', 'low', 'medium', 'high', 'max'] } })
  assert.deepEqual(store.efforts(2), {})
  await session.dispose()
})
