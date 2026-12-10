/**
 * F050 验收轨（Phase 0，按 spec / design §8 立红灯）。
 * 验收轨补充假设（实现轨照此实现）：
 * 1. 包内所有 src 的 .ts/.tsx 都扫描，禁止凭据文件名字面量、child_process、身份字段读数。
 * 2. 显示名由配置 label 注入 descriptor，probe 模块不生成 displayName / label；只读订阅不当身份。
 * 3. 私有路径只从 contracts 导入，不在 agy 包另写 agy-accounts 拼装规则。
 * 被测模块仅在用例内动态加载；转绿只移除 todo，不改断言。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { ROOT, load, temp, privateTree } from '../../../tests/support/f050-harness.ts'
import type { ProfileApi } from '../../../tests/support/f050-api.ts'


function sources() {
  const root = new URL('packages/executor-agy/src/', ROOT)
  const files = readdirSync(root, { recursive: true }).map(String).filter(f => /\.tsx?$/u.test(f))
  assert.ok(files.length > 0, '必须扫描到产品文件，防止空循环假绿')
  return files.map(file => ({ file, code: readFileSync(new URL(file, root), 'utf8') }))
}
test('AC-007：全部产品源码无凭据文件名与读写路径，无 child_process', () => {
  const all = sources(); assert.ok(all.length > 0)
  for (const {file, code} of all) {
    assert.doesNotMatch(code, /antigravity-oauth-token|oauth_creds\.json|google_accounts\.json|credentials\.json|token\.json/iu, file)
    assert.doesNotMatch(code, /(?:node:)?child_process/u, file)
  }
})
test('AC-007：账号显示名不来自探测邮箱/身份，只来自用户配置', () => {
  const all = sources(); assert.ok(all.length > 0)
  for (const {file, code} of all) assert.doesNotMatch(code, /(?:_meta|auth|account|identity)\??\.(?:email|display_name|userName)|\[\s*['"]email['"]\s*\]/u, file)
  const probe = all.find(f => f.file === 'probe.ts'); assert.ok(probe)
  assert.doesNotMatch(probe.code, /(?:displayName|accountLabel)\s*[:=]/u)
  const index = all.find(f => f.file === 'index.ts'); assert.ok(index)
  assert.match(index.code, /label/u)
})
test('AC-007：私有路径规则唯一来自 contracts，不在 agy 包复制 accounts 布局', () => {
  const all = sources(); assert.ok(all.length > 0)
  const relevant = all.filter(f => /agy(?:GeminiDir|PrivateHome)Of/u.test(f.code)); assert.ok(relevant.length > 0)
  for (const f of relevant) assert.match(f.code, /@qiaozhi\/orkest-contracts/u, f.file)
  for (const f of all) assert.doesNotMatch(f.code, /join\([^;\n]*['"]agy-accounts['"]/u, f.file)
})
test('AC-007：配置名进入额外账号描述符，探测只返回订阅不能覆盖用户名字', async t => {
  const { agyProfile } = await load<ProfileApi>('packages/executor-agy/src/profile.ts', ['agyProfile'])
  const { FakeAgyRunner } = await import('./support/fake-agy.ts')
  const profileDir = temp(t); privateTree(profileDir, 'work')
  const profile = agyProfile({ runner: new FakeAgyRunner(), profileDir, userHome: temp(t), accountId: 'work', label: '用户配置名' })
  await profile.runtimeInfo(await profile.probe())
  assert.equal((profile.descriptor as { displayName?: string }).displayName, 'agy（用户配置名）')
})
