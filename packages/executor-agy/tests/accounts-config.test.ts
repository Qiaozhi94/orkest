/**
 * F050 验收轨（Phase 0，按 spec / design §8 立红灯）。
 * 验收轨补充假设（实现轨照此实现）：
 * 1. Config.accounts / label 顶层 volatile；apply 读 getter 并按有效账号注册，缺省 agy 始终存在。
 * 2. 非法项不注册，校验原因进入日志或 effectiveConfig；原因含重复 / default / 字符 / 长度关键词。
 * 3. 同一 Google 身份不可观测，不按显示名去重；同名不同 id 仍注册。
 * 被测模块仅在用例内动态加载；转绿只移除 todo，不改断言。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { load, plugin } from '../../../tests/support/f050-harness.ts'
import type { AgyApi } from '../../../tests/support/f050-api.ts'


test('AC-001：accounts 与 label 都是 volatile', async () => {
  const { Config } = await load<AgyApi>('packages/executor-agy/src/index.ts', ['Config'])
  assert.equal(Config.dict.accounts?.meta?.volatile, true)
  assert.equal(Config.dict.label?.meta?.volatile, true)
})
test('AC-001：两个有效账号同时注册，缺省账号始终存在，同名不去重', async t => {
  const h = await plugin(t, [{ id: 'work', label: '同名' }, { id: 'personal', label: '同名' }])
  assert.deepEqual([...h.registered.keys()], ['agy', 'agy-work', 'agy-personal'])
})
const invalid = [
  ['default', /default|保留/u], ['Work', /字符|小写|格式/u], ['a_b', /字符|格式/u],
  ['', /长度|1.{0,5}24|不能为空/u], ['a'.repeat(25), /长度|24/u], ['../x', /字符|格式/u],
] as const
assert.ok(invalid.length > 0)
for (const [id, reason] of invalid) test(`AC-001：仅 id 改为 ${JSON.stringify(id)} 即拒绝该项，work 不受影响`, async t => {
  const h = await plugin(t, [{ id: 'work', label: '工作号' }])
  assert.ok(h.registered.has('agy-work'), '正例先成立')
  await h.update([{ id: 'work', label: '工作号' }, { id, label: '额外' }])
  assert.deepEqual([...h.registered.keys()], ['agy', 'agy-work'])
  const detail = [...h.warnings, ...[...h.registered.values()].map(a => JSON.stringify(typeof a.effectiveConfig === 'function' ? a.effectiveConfig() : a.effectiveConfig))].join(' ')
  assert.match(detail, reason)
})
test('AC-001：仅第二项 id 从 personal 改成 work → 拒绝重复，不覆盖原句柄', async t => {
  const h = await plugin(t)
  const before = h.registered.get('agy-work')
  await h.update([{ id: 'work', label: '工作号' }, { id: 'work', label: '覆盖号' }])
  assert.equal(h.registered.get('agy-work'), before)
  assert.match(h.warnings.join(' '), /重复|唯一/u)
})
test('AC-001：id 长度 1 与 24 均可，连字符和数字可用', async t => {
  const h = await plugin(t, [{ id: 'a', label: '短' }, { id: 'a'.repeat(24), label: '长' }, { id: 'work-2', label: '数字' }])
  assert.equal(h.registered.size, 4)
  assert.ok(h.registered.has('agy-work-2'))
})
