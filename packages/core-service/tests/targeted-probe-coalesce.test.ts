/**
 * F050-CODE-004（代码检视 Round 1）：定向重新检查只发一次探测——强制的运行时探测先登记，能力清单的普通探测并入它；
 * 不会出现「清单按普通探测判离线、运行时按强制探测判在线」的矛盾读数（与全量重查同一顺序）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { deferred, settle } from '../../../tests/support/f050-harness.ts'
import { reviewFixture } from './f050-review-fixtures.ts'

test('F050-CODE-004：定向重查对目标账号只探测一次（强制），清单与运行时同源', async t => {
  const h = await reviewFixture()
  t.after(() => { h.source.close() })
  const calls: string[] = []
  const gate = deferred()
  const base = h.b.probe.bind(h.b)
  h.b.probe = async (o?: { force?: boolean }) => {
    calls.push(o?.force === true ? 'force' : 'normal')
    if (o?.force === true) await gate.promise
    return { ...await base(o), state: o?.force === true ? 'online' : 'offline', ...(o?.force === true ? {} : { offlineReason: '普通探测的旧结论' }) }
  }
  const targeted = h.facts.probeFresh('agy-work')
  await settle()
  gate.resolve()
  await targeted
  assert.deepEqual(calls, ['force'], '只发一次强制探测，普通探测并入')
  const last = h.facts.lastProbe()!
  assert.equal(last.listings.find(l => l.descriptor.id === 'agy-work')?.capabilities.state, 'online')
  assert.equal(last.runtime.adapters.find(a => a.executorId === 'agy-work')?.state, 'online')
})
