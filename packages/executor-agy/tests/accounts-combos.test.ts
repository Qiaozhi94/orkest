/**
 * F050 验收轨（Phase 0，按 spec / design §8 立红灯）。
 * 验收轨补充假设（实现轨照此实现）：
 * 1. agyProfile / createAgyAdapter options 新增 accountId? / label?，缺省行为不变。
 * 2. descriptor.displayName 为 agy 或 agy（label）；更名不改 descriptor.id、路径、comboRef。
 * 3. 探测模型按账号独立，测试通过 runner 替身控制登录态，不读取身份。
 * 被测模块仅在用例内动态加载；转绿只移除 todo，不改断言。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { load, temp, privateTree } from '../../../tests/support/f050-harness.ts'
import type { ProfileApi } from '../../../tests/support/f050-api.ts'


async function profiles(t: import('node:test').TestContext) {
  const { agyProfile } = await load<ProfileApi>('packages/executor-agy/src/profile.ts', ['agyProfile'])
  const { FakeAgyRunner } = await import('./support/fake-agy.ts')
  const profileDir = temp(t); const userHome = temp(t, 'home')
  privateTree(profileDir); privateTree(profileDir, 'work')
  const a = new FakeAgyRunner(); const b = new FakeAgyRunner()
  const base = { profileDir, userHome }
  return { a, b, first: agyProfile({ ...base, runner: a }), second: agyProfile({ ...base, runner: b, accountId: 'work', label: '工作号' }), agyProfile, base }
}
test('AC-002：两账号同模型组合 ref 不同，缺省 ref 为 F047 原串', async t => {
  const h = await profiles(t)
  const { comboRefOf } = await import('@qiaozhi/orkest-contracts')
  const infos = await Promise.all([h.first, h.second].map(async p => p.runtimeInfo(await p.probe())))
  assert.equal(infos.length, 2)
  assert.deepEqual(infos.map(i => i.executorId), ['agy', 'agy-work'])
  const refs = infos.map(i => { assert.ok((i.availableModels?.length ?? 0) > 0); return comboRefOf({ executorId: i.executorId, model: 'gemini-4-neon', effort: 'high' }) })
  assert.deepEqual(refs, ['agy//gemini-4-neon/high', 'agy-work//gemini-4-neon/high'])
  assert.notEqual(refs[0], refs[1])
})
test('AC-002：更名与重新创建 profile 均不改变 id / ref，描述符带用户显示名', async t => {
  const h = await profiles(t)
  const renamed = h.agyProfile({ ...h.base, runner: h.b, accountId: 'work', label: '新名' })
  assert.equal(renamed.descriptor.id, h.second.descriptor.id)
  assert.equal((renamed.descriptor as unknown as { displayName: string }).displayName, 'agy（新名）')
  assert.equal((h.first.descriptor as unknown as { displayName: string }).displayName, 'agy')
})
test('AC-002 / FR-006：仅额外账号登录态不同，不共享模型目录或探测账本', async t => {
  const h = await profiles(t)
  h.b.auth = 'not_signed_in'
  const first = await h.first.runtimeInfo(await h.first.probe())
  const second = await h.second.runtimeInfo(await h.second.probe())
  assert.equal(first.state, 'online'); assert.ok((first.availableModels?.length ?? 0) > 0)
  assert.equal(second.state, 'offline'); assert.deepEqual(second.availableModels ?? [], [])
  assert.ok(h.a.spawns.length > 0); assert.ok(h.b.spawns.length > 0)
  for (const s of h.a.spawns) assert.ok(s.argv.includes('/agy-home/.gemini') || s.argv.some(x => x.endsWith('/agy-home/.gemini')))
  for (const s of h.b.spawns) assert.ok(s.argv.some(x => x.endsWith('/agy-accounts/work/.gemini')))
})
