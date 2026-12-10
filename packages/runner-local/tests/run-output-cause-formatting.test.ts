/** F039：原 cause 无法安全呈现，也必须保留读取失败及原 cause。 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { createLocalRunner } from '../src/index.ts'
import { OutputErrorSeam } from './support/output-error-seam.ts'

const cases: readonly { name: string; makeCause: () => unknown }[] = [
  {
    name: 'Error.message getter throws',
    makeCause: () => Object.defineProperty(new Error(), 'message', {
      configurable: true,
      get() { throw new Error('formatting getter failed') },
    }),
  },
  {
    name: 'Error proxy refuses message access',
    makeCause: () => new Proxy(new Error('unreadable provider reason'), {
      get(target, key, receiver) {
        if (key === 'message') throw new Error('proxy message access failed')
        return Reflect.get(target, key, receiver)
      },
    }),
  },
  {
    name: 'non-Error primitive conversion throws',
    makeCause: () => ({ [Symbol.toPrimitive]() { throw new Error('primitive conversion failed') } }),
  },
  {
    name: 'Error.message itself refuses string conversion',
    makeCause: () => Object.defineProperty(new Error(), 'message', {
      configurable: true,
      value: { toString() { throw new Error('message string conversion failed') } },
    }),
  },
  {
    name: 'revoked Error proxy cannot be inspected',
    makeCause: () => {
      const { proxy, revoke } = Proxy.revocable(new Error('revoked reason'), {})
      revoke()
      return proxy
    },
  },
]

for (const { name, makeCause } of cases) {
  for (const stream of ['stdout', 'stderr'] as const) {
    test(`F039：${stream} cause ${name} 仍以读取失败拒绝并保留原 cause`, async () => {
      const cause = makeCause()
      const seam = new OutputErrorSeam()
      seam.onStart = () => {
        seam.stdout.emit('data', Buffer.from('{"valid":"complete output"}\n'))
        seam[stream].emit('error', cause)
        seam.finish()
      }
      await assert.rejects(createLocalRunner(seam).run({
        argv: ['offline-fixture'], cwd: process.cwd(), timeoutMs: 1500,
      }), error => {
        assert.ok(error instanceof Error, '读取失败仍应以 Error 拒绝')
        assert.equal(error.cause, cause, '格式化异常不得替换或丢失原 cause')
        assert.equal(typeof error.message, 'string')
        assert.ok(error.message.includes(stream), '读取故障消息仍须保留流信息')
        return true
      })
      assert.ok(seam.terminateCalls > 0 && seam.waitCalls > 0, '拒绝前完成公开 seam 的回收尝试')
    })
  }
}
