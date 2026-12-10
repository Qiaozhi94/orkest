/**
 * F015-CODE-013 —— 产出列表的「新数据不被旧结果覆盖」：轮询与登记后的 refreshOutputs 共用一个请求序号闸，
 * 更早发出、更晚返回的结果丢弃（不论它是轮询还是刷新）；按发出顺序先后返回的都照常落地。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { createLatestGate } from '../src/client/latest.ts'

test('更早发出的请求晚于更新的请求返回：丢弃，不覆盖', () => {
  const gate = createLatestGate()
  const poll = gate.issue()
  const refresh = gate.issue()
  assert.equal(gate.accept(refresh), true, '登记后的刷新先回：落地（含新 revision）')
  assert.equal(gate.accept(poll), false, '更早发出的轮询晚回：丢弃，不把新 revision 盖掉')
})

test('按发出顺序返回：都落地；重复交回同一序号不再落地', () => {
  const gate = createLatestGate()
  const a = gate.issue()
  const b = gate.issue()
  assert.equal(gate.accept(a), true)
  assert.equal(gate.accept(b), true)
  assert.equal(gate.accept(b), false)
})

test('run：只把最新结果交给 apply；出错同样按序号丢弃', async () => {
  const gate = createLatestGate()
  const applied: string[] = []
  let releaseOld: (v: string) => void = () => {}
  const old = gate.run(new Promise<string>(resolve => { releaseOld = resolve }), v => { applied.push(`old:${v}`) }, () => { applied.push('old:error') })
  const fresh = gate.run(Promise.resolve('new'), v => { applied.push(`new:${v}`) }, () => { applied.push('new:error') })
  await fresh
  releaseOld('stale')
  await old
  assert.deepEqual(applied, ['new:new'])
  const failing = gate.run(Promise.reject(new Error('boom')), () => { applied.push('x') }, e => { applied.push(`err:${(e as Error).message}`) })
  await failing
  assert.deepEqual(applied, ['new:new', 'err:boom'])
})
