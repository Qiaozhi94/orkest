/**
 * F016 T017：行为投影里「执行」可新派；Evidence 不可用时投影 `available: false`（输入框据此置灰），其余行为不带该字段。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { ProjectionService } from '../src/logic.ts'
import { dispatchHarness } from './support/dispatch-harness.ts'

test('「执行」可新派；available 跟随行为可用性（Evidence），其余行为不受影响', async () => {
  const h = await dispatchHarness()
  const of = (available: boolean) => new ProjectionService({ store: h.f.store, readSessionEvents: async () => [], behaviorAvailable: mode => mode !== 'execute' || available }).behaviors()
  const on = of(true).find(b => b.mode === 'execute')
  assert.deepEqual([on?.selectable, on?.available, on?.session], [true, undefined, 'fresh'])
  assert.equal(of(false).find(b => b.mode === 'execute')?.available, false)
  assert.equal(of(false).find(b => b.mode === 'implement')?.available, undefined)
  assert.equal(new ProjectionService({ store: h.f.store, readSessionEvents: async () => [] }).behaviors().find(b => b.mode === 'execute')?.available, undefined, '没有登记表（旧装配）不判')
})
