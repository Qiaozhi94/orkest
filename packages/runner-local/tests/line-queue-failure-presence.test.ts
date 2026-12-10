/** F039 CODE002：只依公开 LineQueue 契约，区分无参 EOF 与显式 undefined 故障。 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { LineQueue } from '../src/lines.ts'

const causes = [
  { name: 'undefined', value: undefined },
  { name: 'string', value: 'opaque string read fault' },
  { name: 'Error', value: new Error('original read fault') },
] as const

function sameCause(cause: unknown): (actual: unknown) => boolean {
  return actual => { assert.equal(actual, cause, '必须拒绝为原 cause，保留值及身份'); return true }
}

test('F039 CODE002 GREEN：close() 无参是正常 EOF；pending waiter 与后续 next 正常结束', async () => {
  const queue = new LineQueue()
  const pending = queue.next()
  queue.close()
  assert.equal((await pending).done, true)
  assert.equal((await queue.next()).done, true)
})

test('F039 CODE002 GREEN：正常 close() 前的完整排队行按序读完，再 EOF', async () => {
  const queue = new LineQueue()
  queue.push('first complete line')
  queue.push('second complete line')
  queue.close()
  assert.deepEqual(await queue.next(), { value: 'first complete line', done: false })
  assert.deepEqual(await queue.next(), { value: 'second complete line', done: false })
  assert.equal((await queue.next()).done, true)
})

test('F039 CODE002 GREEN：正常 close() 双调用幂等，后来的 failure 不改写 EOF', async () => {
  const queue = new LineQueue()
  queue.close()
  queue.close(new Error('late duplicate close'))
  assert.equal((await queue.next()).done, true)
})

for (const { name, value: cause } of causes) {
  test(`F039 CODE002：close(${name}) 是明确失败，pending waiter 与后续 next 都拒绝原 cause`, async () => {
    const queue = new LineQueue()
    const pendingRejection = assert.rejects(queue.next(), sameCause(cause))
    queue.close(cause)
    await pendingRejection
    await assert.rejects(queue.next(), sameCause(cause))
  })

  test(`F039 CODE002：排队完整行先于 close(${name}) 故障，读完再拒绝`, async () => {
    const queue = new LineQueue()
    queue.push('first complete line')
    queue.push('second complete line')
    queue.close(cause)
    assert.deepEqual(await queue.next(), { value: 'first complete line', done: false })
    assert.deepEqual(await queue.next(), { value: 'second complete line', done: false })
    await assert.rejects(queue.next(), sameCause(cause))
    await assert.rejects(queue.next(), sameCause(cause))
  })

  test(`F039 CODE002：close(${name}) 后再 close() 幂等，正常 EOF 不覆盖原失败`, async () => {
    const queue = new LineQueue()
    queue.close(cause)
    queue.close()
    await assert.rejects(queue.next(), sameCause(cause))
  })
}
