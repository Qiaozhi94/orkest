/**
 * F050 验收轨（Phase 0，按 spec / design §8 立红灯）。
 * 验收轨补充假设（实现轨照此实现）：
 * 1. preparePrivateDir 新增 accountId?，沿用 {ok,home,geminiDir}/{ok:false,reason}；prepareLaunch 拒绝 code=protocol。
 * 2. 从 orkest 到 .gemini 逐层 lstat 真目录与当前 uid；agy-accounts/id/.gemini 均 0700，坏权限不代修。
 * 3. realpath 失败用用户 .gemini 悬空链接与循环链接构造；安全 profile 链接可用，只有落点改进用户目录才拒绝。
 * 4. 每个反例先在同一夹具核验正例，再只替换一层目录为链接 / 改一项内容 / 权限。
 * 被测模块仅在用例内动态加载；转绿只移除 todo，不改断言。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { load, temp, privateTree } from '../../../tests/support/f050-harness.ts'
import type { PrivateApi, ProfileApi } from '../../../tests/support/f050-api.ts'


const api = () => load<PrivateApi>('packages/executor-agy/src/private-dir.ts', ['preparePrivateDir'])
const why = (r: Awaited<ReturnType<PrivateApi['preparePrivateDir']>>) => r.ok ? '' : r.reason
async function fixture(t: import('node:test').TestContext) {
  const profileDir = temp(t); const userHome = temp(t, 'home')
  const a = privateTree(profileDir); const b = privateTree(profileDir, 'work')
  const m = await api()
  const check = (accountId?: string) => m.preparePrivateDir({ profileDir, userHome, ...(accountId === undefined ? {} : { accountId }) })
  assert.equal((await check()).ok, true)
  assert.equal((await check('work')).ok, true)
  return { profileDir, userHome, a, b, check, m }
}
test('AC-003：两个账号真实目录互不嵌套，各层当前 uid、0700，用户目录未写', async t => {
  const { profileDir, userHome, a, b, check } = await fixture(t)
  const dirs = [a, b]; assert.equal(dirs.length, 2)
  for (const dir of dirs) {
    assert.equal(lstatSync(dir).isSymbolicLink(), false)
    assert.equal(statSync(dir).uid, process.getuid?.())
    assert.equal(statSync(dir).mode & 0o777, 0o700)
  }
  assert.equal(relative(a, b).startsWith('..'), true)
  assert.equal(relative(b, a).startsWith('..'), true)
  assert.equal((await check('work')).ok, true)
  assert.equal(statSync(join(profileDir, 'orkest', 'agy-accounts')).mode & 0o777, 0o700)
  assert.equal(existsSync(join(userHome, '.gemini')), false)
})
test('AC-003：新目录按账号创建，缺 profile 不回退', async t => {
  const m = await api(); const profileDir = temp(t); const userHome = temp(t)
  const r = await m.preparePrivateDir({ profileDir, userHome, accountId: 'work' })
  assert.ok(r.ok, why(r)); assert.equal(r.geminiDir, join(profileDir, 'orkest', 'agy-accounts', 'work', '.gemini'))
  const bad = await m.preparePrivateDir({ profileDir: undefined, userHome, accountId: 'work' })
  assert.equal(bad.ok, false); assert.match(why(bad), /profile|私有目录/u)
})
test('AC-003 / design §7 反例一：agy-accounts → orkest 且 id=agy-home，不能共用缺省目录', async t => {
  const h = await fixture(t)
  assert.equal((await h.m.preparePrivateDir({ profileDir: h.profileDir, userHome: h.userHome, accountId: 'agy-home' })).ok, true)
  rmSync(join(h.profileDir, 'orkest', 'agy-accounts'), { recursive: true })
  symlinkSync(join(h.profileDir, 'orkest'), join(h.profileDir, 'orkest', 'agy-accounts'), 'dir')
  const bad = await h.m.preparePrivateDir({ profileDir: h.profileDir, userHome: h.userHome, accountId: 'agy-home' })
  assert.equal(bad.ok, false); assert.match(why(bad), /链接|symlink|落点/u)
  assert.equal((await h.check()).ok, true, '缺省账号仍可用')
})
const layers = [['orkest'], ['orkest', 'agy-accounts'], ['orkest', 'agy-accounts', 'work'], ['orkest', 'agy-accounts', 'work', '.gemini']]
assert.ok(layers.length > 0)
for (const parts of layers) test(`AC-003：仅 ${parts.join('/')} 改为指向原目录的链接也拒绝`, async t => {
  const h = await fixture(t); const p = join(h.profileDir, ...parts); const moved = `${p}-real`
  renameSync(p, moved); symlinkSync(moved, p, 'dir')
  const bad = await h.check('work')
  assert.equal(bad.ok, false); assert.match(why(bad), /链接|symlink|落点/u)
})
for (const accountId of [undefined, 'work']) test(`AC-003 / design §7 反例二：profile 根链接入用户 .gemini，${accountId ?? '缺省'} 拒绝`, async t => {
  const h = await fixture(t)
  const alias = join(temp(t), 'profile')
  symlinkSync(h.profileDir, alias, 'dir')
  assert.equal((await h.m.preparePrivateDir({ profileDir: alias, userHome: h.userHome, ...(accountId === undefined ? {} : { accountId }) })).ok, true, '安全落点的 profile 链接正例')
  rmSync(alias)
  const nested = join(h.userHome, '.gemini', 'nested'); mkdirSync(nested, { recursive: true, mode: 0o700 })
  privateTree(nested); privateTree(nested, 'work'); symlinkSync(nested, alias, 'dir')
  const bad = await h.m.preparePrivateDir({ profileDir: alias, userHome: h.userHome, ...(accountId === undefined ? {} : { accountId }) })
  assert.equal(bad.ok, false); assert.match(why(bad), /用户|gemini|落点/u)
})
for (const kind of ['悬空', '循环']) test(`AC-003：用户 .gemini 的 realpath ${kind}失败即拒绝`, async t => {
  const h = await fixture(t); const p = join(h.userHome, '.gemini')
  symlinkSync(kind === '悬空' ? join(h.userHome, '不存在') : p, p, 'dir')
  const bad = await h.check('work')
  assert.equal(bad.ok, false); assert.match(why(bad), /realpath|链接|解析|落点/u)
})
for (const accountId of [undefined, 'work']) {
  for (const relation of ['相同', '用户是祖先', '私有是祖先']) test(`AC-003：${accountId ?? '缺省'} 实际落点与用户目录${relation}即拒绝`, async t => {
    const h = await fixture(t)
    const gemini = accountId === undefined ? h.a : h.b
    let userHome: string
    if (relation === '相同') userHome = join(gemini, '..')
    else if (relation === '用户是祖先') {
      userHome = temp(t, 'alias-home')
      symlinkSync(h.profileDir, join(userHome, '.gemini'), 'dir')
    } else {
      userHome = join(gemini, 'nested-home')
      mkdirSync(join(userHome, '.gemini'), { recursive: true, mode: 0o700 })
    }
    const bad = await h.m.preparePrivateDir({ profileDir: h.profileDir, userHome, ...(accountId === undefined ? {} : { accountId }) })
    assert.equal(bad.ok, false)
    assert.match(why(bad), /用户|gemini|嵌套|落点/u)
  })
}
for (const part of ['agy-accounts', 'work', '.gemini']) test(`AC-003：只改 ${part} 的 0700 权限，work 拒绝且不代修`, async t => {
  const h = await fixture(t)
  const p = part === 'agy-accounts' ? join(h.profileDir, 'orkest', part) : part === 'work' ? join(h.b, '..') : h.b
  chmodSync(p, 0o755)
  const bad = await h.check('work')
  assert.equal(bad.ok, false); assert.match(why(bad), /权限|0700/u)
  assert.equal(statSync(p).mode & 0o777, 0o755)
  assert.equal((await h.check()).ok, true)
})
test('AC-003：只有 work 内容植入技能，默认账号与原文件均不受影响', async t => {
  const h = await fixture(t)
  const p = join(h.b, 'skills', 'x'); mkdirSync(p, { recursive: true }); writeFileSync(join(p, 'SKILL.md'), '技能')
  const bad = await h.check('work')
  assert.equal(bad.ok, false); assert.match(why(bad), /skills/u)
  assert.equal((await h.check()).ok, true)
  assert.equal(readFileSync(join(p, 'SKILL.md'), 'utf8'), '技能')
})
test('AC-003：两账号 prepareLaunch 各用自己目录，核验失败 code=protocol 且不 spawn', async t => {
  const h = await fixture(t)
  const { agyProfile } = await load<ProfileApi>('packages/executor-agy/src/profile.ts', ['agyProfile'])
  const { FakeAgyRunner } = await import('./support/fake-agy.ts'); const runner = new FakeAgyRunner()
  const ids = [undefined, 'work']; assert.ok(ids.length > 0)
  for (const accountId of ids) {
    const p = agyProfile({ runner, profileDir: h.profileDir, userHome: h.userHome, ...(accountId === undefined ? {} : { accountId }) })
    const plan = await p.prepareLaunch({ workspace: temp(t), env: {} } as never)
    assert.equal(plan.argv.filter(x => x === '--gemini-dir').length, 1)
    assert.equal(plan.argv[plan.argv.indexOf('--gemini-dir') + 1], accountId === undefined ? h.a : h.b)
  }
  mkdirSync(join(h.b, 'hooks'))
  writeFileSync(join(h.b, 'hooks', 'x.json'), '{}')
  const p = agyProfile({ runner, profileDir: h.profileDir, userHome: h.userHome, accountId: 'work' })
  await assert.rejects(() => p.prepareLaunch({ workspace: temp(t), env: {} } as never), (e: {code?: string; message?: string}) => { assert.equal(e.code, 'protocol'); assert.match(e.message ?? '', /hooks/u); return true })
  assert.equal(runner.spawns.length, 0)
})
