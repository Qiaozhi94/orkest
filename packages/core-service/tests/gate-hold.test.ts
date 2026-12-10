/**
 * 重叠重启（实例锁被拒后有上限地等锁）：门控层的「暂缓」——等锁期间返回确定的拒绝（instance_locked，带原因），
 * 不是笼统的 not_ready；等到锁后照常打开，等满仍被拒则转为失败。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { CoreGate } from '../src/gate.ts'
import { reject } from '../src/rejection.ts'

test('hold：等锁期间返回该拒绝；之后 open 照常放行', async () => {
  const gate = new CoreGate()
  gate.hold(reject('instance_locked', '另一个 Orkest 实例（pid 1）正在使用这份数据'))
  const r = await gate.call(() => 'ok')
  assert.ok(typeof r === 'object' && r.code === 'instance_locked', JSON.stringify(r))
  gate.open({} as never)
  assert.equal(await gate.call(() => 'ok'), 'ok')
})

test('hold 之后等满仍被拒：fail 转为失败；关停后不再打开', async () => {
  const gate = new CoreGate()
  gate.hold(reject('instance_locked', 'x'))
  gate.fail(reject('instance_locked', '等满仍被拒'))
  const r = await gate.call(() => 'ok')
  assert.ok(typeof r === 'object' && r.code === 'instance_locked' && r.message === '等满仍被拒')
  const g2 = new CoreGate()
  g2.hold(reject('instance_locked', 'x'))
  g2.close()
  g2.open({} as never)
  const r2 = await g2.call(() => 'ok')
  assert.ok(typeof r2 === 'object' && r2.code === 'not_ready')
})
