/**
 * F014-CODE-002 / 017：进程已退出而 stdout 还被逃逸的后代握着——退出收尾不挂住，之后到的帧不再处理。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { ProcessLifecycle } from '../src/lifecycle.ts'

test('进程退出、stdout 不关：限时后照常收尾；之后的帧不处理', async () => {
  let release: () => void = () => undefined
  const hold = new Promise<void>(resolve => { release = resolve })
  const handled: string[] = []
  let exitedCalls = 0
  const lines: AsyncIterable<string> = (async function * () {
    yield 'before'
    await hold
    yield 'after'
  })()
  const process = {
    lines,
    stderr: (async function * () { /* 空 */ })(),
    exit: Promise.resolve({ code: 0 }),
    endStdin() {},
    async terminate() {},
  }
  new ProcessLifecycle({ process: process as never, handleLine: l => { handled.push(l) }, emitFailure() {}, exited() { exitedCalls += 1 }, stdoutDrainMs: 10 })
  await new Promise(resolve => { setTimeout(resolve, 80) })
  assert.equal(exitedCalls, 1, '限时后收尾')
  release()
  await new Promise(resolve => { setTimeout(resolve, 10) })
  assert.deepEqual(handled, ['before'], '收尾之后到的帧不处理')
})
