/**
 * BUG-20261007001：可取消的流（`abortable`）。源挂在「等下一项」上时，取消即结束并通知源收尾；不给信号时原样透传。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { abortable } from '../src/abortable.ts'

/** 只产出 first、之后永远等下去的源（模拟「等下一次变化」）；记录 return 是否被调用。 */
function hangingSource<T>(first: T) {
  const state = { returned: false }
  const source: AsyncIterable<T> = {
    [Symbol.asyncIterator]() {
      let sent = false
      return {
        next: () => (sent ? new Promise<IteratorResult<T>>(() => {}) : (sent = true, Promise.resolve({ value: first, done: false }))),
        return: async () => { state.returned = true; return { value: undefined, done: true } },
      }
    },
  }
  return { source, state }
}

test('源挂起时取消：流立即结束，并通知源收尾', async () => {
  const { source, state } = hangingSource('a')
  const ac = new AbortController()
  const seen: string[] = []
  const done = (async () => { for await (const v of abortable(source, ac.signal)) seen.push(v) })()
  await new Promise(r => setTimeout(r, 20))
  ac.abort()
  await Promise.race([done, new Promise((_, reject) => { setTimeout(() => { reject(new Error('取消后 200ms 仍未结束')) }, 200) })])
  assert.deepEqual(seen, ['a'])
  assert.equal(state.returned, true)
})

test('已取消的信号：一项都不产出；不给信号：原样透传到源结束', async () => {
  const ac = new AbortController()
  ac.abort()
  const seen: number[] = []
  for await (const v of abortable(hangingSource(1).source, ac.signal)) seen.push(v)
  assert.deepEqual(seen, [])
  async function* finite() { yield 1; yield 2 }
  const all: number[] = []
  for await (const v of abortable(finite(), undefined)) all.push(v)
  assert.deepEqual(all, [1, 2])
})
