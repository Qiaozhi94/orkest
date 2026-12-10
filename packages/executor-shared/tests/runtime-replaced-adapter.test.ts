/**
 * F050-CODE-002（代码检视 Round 2）：运行时提供者在等某个适配器的 runtimeInfo 时，同 id 被删后加回（换了适配器实例），
 * 这次 `local()` 不得把旧实例的读数当成该执行器的结果交出去（报状态未知）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { deferred, info, registryPair } from '../../../tests/support/f050-harness.ts'

test('F050-CODE-002：旧实例 runtimeInfo 晚到时已被替换，local() 对该执行器报状态未知而不是旧读数', async () => {
  const h = await registryPair()
  const { RuntimeInfoProvider } = await import('../src/runtime.ts')
  const p = new RuntimeInfoProvider({ runtimeId: 'local', executors: h.registry })
  const entered = deferred()
  const release = deferred()
  h.b.runtimeInfo = async () => { entered.resolve(); await release.promise; return info('agy-work', { availableModels: ['OLD'] }) }
  const pending = p.local({ force: true })
  await entered.promise
  h.off()
  h.registry.register(h.make('agy-work'))
  release.resolve()
  const work = (await pending).adapters.find(a => a.executorId === 'agy-work')
  assert.ok(work)
  assert.notDeepEqual(work.availableModels, ['OLD'])
  assert.equal(work.stateUnknown, true)
})
