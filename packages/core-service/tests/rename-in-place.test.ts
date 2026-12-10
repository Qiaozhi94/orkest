/**
 * F050-CODE-003（代码检视 Round 1）：agy 账号在线改名是「同一适配器原地换描述符显示名 + 重新登记」——运行时视图与组合名都要换成新名，
 * 不能因为 Core 手里的 listing 与 live 引用同一个（已被改过的）描述符就判成「没改名」。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { reviewFixture } from './f050-review-fixtures.ts'

test('F050-CODE-003：原地改名后运行时行与组合名都换成新名', async t => {
  const h = await reviewFixture()
  t.after(() => { h.source.close() })
  const before = (await h.facts.read()).combos.filter(c => c.executorId === 'agy-work')
  assert.ok(before.length > 0)
  for (const c of before) assert.match(c.label, /^agy（旧名） · /u)
  ;(h.b.descriptor as { displayName?: string }).displayName = 'agy（新名）'
  h.registry.register(h.b)
  const view = await h.source.view()
  assert.equal(view.executors.find(e => e.executorId === 'agy-work')?.displayName, 'agy（新名）')
  const after = (await h.facts.read()).combos.filter(c => c.executorId === 'agy-work')
  assert.ok(after.length > 0)
  for (const c of after) assert.match(c.label, /^agy（新名） · /u)
})
