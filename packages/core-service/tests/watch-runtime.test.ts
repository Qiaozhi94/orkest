/**
 * F014 T019（spec IR-001 / AC-015；design §4；静默失效 #25）——`watchRuntime` 推送流：先立即推一次；运行时变化或存储变化都推（合流）；
 * 收取消信号即结束；Core 关闭也结束。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { coalescedChanges } from '../src/change-stream.ts'

const tick = (ms = 5): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

function source(): { subscribe: (l: () => void) => () => void; fire(): void; size(): number } {
  const ls = new Set<() => void>()
  return { subscribe: l => { ls.add(l); return () => { ls.delete(l) } }, fire: () => { for (const l of ls) l() }, size: () => ls.size }
}

test('先立即产出一次，之后每批变化产出一次（窗口内合流）', async () => {
  const a = source()
  const enders = new Set<() => void>()
  const it = coalescedChanges([a.subscribe], 10, enders)[Symbol.asyncIterator]()
  assert.equal((await it.next()).done, false)
  a.fire(); a.fire(); a.fire()
  assert.equal((await it.next()).done, false)
  let extra = false
  void it.next().then(() => { extra = true })
  await tick(30)
  assert.equal(extra, false, '三次变化只产出一次')
  await it.return?.()
})

test('任一来源变化都产出', async () => {
  const a = source(), b = source()
  const it = coalescedChanges([a.subscribe, b.subscribe], 1, new Set())[Symbol.asyncIterator]()
  await it.next()
  b.fire()
  assert.equal((await it.next()).done, false)
  await it.return?.()
})

test('关闭（调 enders）结束挂着的迭代并退订', async () => {
  const a = source()
  const enders = new Set<() => void>()
  const it = coalescedChanges([a.subscribe], 1, enders)[Symbol.asyncIterator]()
  await it.next()
  const pending = it.next()
  for (const end of enders) end()
  assert.equal((await pending).done, true)
  assert.equal(a.size(), 0)
})

test('return 退订、从 enders 摘除', async () => {
  const a = source()
  const enders = new Set<() => void>()
  const it = coalescedChanges([a.subscribe], 1, enders)[Symbol.asyncIterator]()
  await it.next()
  await it.return?.()
  assert.equal(a.size(), 0)
  assert.equal(enders.size, 0)
})
