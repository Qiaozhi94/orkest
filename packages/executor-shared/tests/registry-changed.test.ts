/**
 * F050 验收轨（Phase 0，按 spec / design §8 立红灯）。
 * 验收轨补充假设（实现轨照此实现）：
 * 1. ExecutorRegistry.onChange(listener) 返回取消函数；注册/注销/同句柄描述符改名触发。
 * 2. 同句柄重新 register 视为描述符更新通知，旧注销函数仍只对应旧代；index 接 notifyChanged。
 * 被测模块仅在用例内动态加载；转绿只移除 todo，不改断言。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registryPair, ROOT } from '../../../tests/support/f050-harness.ts'


test('AC-005：注册、改名、注销各推 changed，取消订阅后不再推', async () => {
  const h = await registryPair(); const r = h.registry as unknown as { onChange(fn: () => void): () => void }
  let count = 0; const stop = r.onChange(() => { count++ })
  const extra = h.make('agy-home'); const off = h.registry.register(extra); assert.equal(count, 1)
  Object.assign(extra.descriptor, { displayName: 'agy（新名）' }); h.registry.register(extra); assert.equal(count, 2)
  off(); assert.equal(count, 2, '旧代注销不改变集合，不发伪通知')
  stop(); h.registry.register(h.make('agy-other')); assert.equal(count, 2)
})
test('AC-005：有效注销推送、重复注销不推，另一个账号仍在册', async () => {
  const h = await registryPair(); let count = 0
  const stop = (h.registry as unknown as {onChange(f: () => void): () => void}).onChange(() => { count++ })
  h.off(); assert.equal(count, 1); h.off(); assert.equal(count, 1)
  assert.ok(h.registry.adapter('agy')); stop()
})
test('AC-005：装配把 registry changed 接 runtimeProvider.notifyChanged', () => {
  const code = readFileSync(new URL('packages/executor-shared/src/index.ts', ROOT), 'utf8')
  assert.match(code, /(?:registry|executors)\.onChange\([\s\S]{0,180}runtimeProvider\.notifyChanged\(/u)
})
