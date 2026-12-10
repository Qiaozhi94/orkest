/** F039：provider 原异常优先；读取诊断的可选附加不能引入新的异常。 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { createLocalRunner } from '../src/index.ts'
import { OutputErrorSeam, deferred, tick, within } from './support/output-error-seam.ts'

type Hazard = 'defineProperty throws' | 'isExtensible throws' | 'occupancy inspection throws' | 'unknown property occupied'

const hazards: readonly Hazard[] = [
  'defineProperty throws',
  'isExtensible throws',
  'occupancy inspection throws',
  'unknown property occupied',
]

for (const hazard of hazards) {
  test(`F039 GREEN：provider Proxy (${hazard}) 保留原身份 / cause，回收尝试收尾后才拒绝`, async () => {
    const providerCause = { provider: 'original opaque cause' }
    const target = new Error('original provider observation failure', { cause: providerCause })
    const originalKeys = Reflect.ownKeys(target)
    const originalDescriptors = Object.getOwnPropertyDescriptors(target)
    const occupiedValue = { owner: 'provider-existing-diagnostic' }
    const provider = new Proxy(target, {
      defineProperty(error, key, descriptor) {
        if (Reflect.getOwnPropertyDescriptor(error, key) === undefined && hazard === 'defineProperty throws') {
          throw new TypeError('provider refuses any new property')
        }
        return Reflect.defineProperty(error, key, descriptor)
      },
      isExtensible(error) {
        if (hazard === 'isExtensible throws') throw new TypeError('provider extensibility inspection failed')
        return Reflect.isExtensible(error)
      },
      getOwnPropertyDescriptor(error, key) {
        const existing = Reflect.getOwnPropertyDescriptor(error, key)
        if (existing !== undefined) return existing
        if (hazard === 'occupancy inspection throws') throw new TypeError('provider occupancy inspection failed')
        if (hazard === 'unknown property occupied') {
          return { value: occupiedValue, enumerable: false, writable: false, configurable: true }
        }
        return undefined
      },
      has(error, key) {
        if (Reflect.has(error, key)) return true
        if (hazard === 'occupancy inspection throws') throw new TypeError('provider occupancy inspection failed')
        return hazard === 'unknown property occupied'
      },
    })
    const seam = new OutputErrorSeam()
    const release = deferred<boolean>()
    seam.waitResult = () => release.promise
    seam.onStart = () => {
      seam.stdout.emit('error', new Error('stdout read failed'))
      seam.stderr.emit('end')
      seam.outcome.reject(provider)
    }
    let settled = false
    const result = createLocalRunner(seam).run({ argv: ['offline-fixture'], cwd: process.cwd(), timeoutMs: 1500 })
      .then(value => { settled = true; return { value } }, error => { settled = true; return { error } })
    try {
      await within(seam.terminated.promise, 500, 'provider / read 故障应启动回收')
      await tick()
      assert.ok(seam.waitCalls > 0, '回收等待须通过公开 seam')
      assert.equal(settled, false, 'waitForExit 门闩未释放，不能提前拒绝')
      release.resolve(false)
      const outcome = await within(result, 800, '回收尝试结束之后应拒绝')
      assert.ok('error' in outcome, '已有 provider 失败不得返回正常结果')
      assert.equal(outcome.error, provider, '任何诊断附加故障都不得替换 provider 原对象')
      assert.equal(outcome.error.cause, providerCause)
      assert.equal(outcome.error.message, 'original provider observation failure')
      assert.deepEqual(Reflect.ownKeys(target), originalKeys, '失败 / 占用时不能添加新属性')
      assert.deepEqual(Object.getOwnPropertyDescriptors(target), originalDescriptors, '原有 provider 字段不得改写')
    } finally {
      release.resolve(false)
      seam.finish()
      await result
    }
  })
}
