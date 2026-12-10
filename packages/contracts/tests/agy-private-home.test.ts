/**
 * F050 验收轨（Phase 0，按 spec / design §8 立红灯）。
 * 验收轨补充假设（实现轨照此实现）：
 * 1. 省略 accountId 表示缺省账号；反查 agy 返回空字符串（区别于非家族 undefined）。
 * 2. 派生入口拒绝 default 与非法 id，错误含账号/id；agy- 后缀按同一规则核验。
 * 3. 浏览器侧仅做字符串派生，不访问文件系统。
 * 被测模块仅在用例内动态加载；转绿只移除 todo，不改断言。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { load } from '../../../tests/support/f050-harness.ts'
import type { PathsApi } from '../../../tests/support/f050-api.ts'


const api = () => load<PathsApi>('packages/contracts/src/agy-private-home.ts', ['AGY_ACCOUNT_ID_PATTERN', 'agyExecutorIdOf', 'agyAccountOfExecutor', 'agyPrivateHomeOf', 'agyGeminiDirOf'])
test('AC-002：缺省路径与执行器 id 和 F047 逐字一致', async () => {
  const m = await api()
  assert.equal(m.agyExecutorIdOf(), 'agy')
  assert.equal(m.agyAccountOfExecutor('agy'), '')
  assert.equal(m.agyPrivateHomeOf('/p/prof'), '/p/prof/orkest/agy-home')
  assert.equal(m.agyGeminiDirOf('/p/prof'), '/p/prof/orkest/agy-home/.gemini')
})
test('AC-002：work / home 同时派生，互不相同、互不嵌套且可反查', async () => {
  const m = await api()
  const ids = ['work', 'home']; assert.ok(ids.length > 0)
  const dirs = ids.map(id => m.agyPrivateHomeOf('/p/prof', id))
  assert.deepEqual(dirs, ['/p/prof/orkest/agy-accounts/work', '/p/prof/orkest/agy-accounts/home'])
  for (const id of ids) {
    assert.equal(m.agyExecutorIdOf(id), `agy-${id}`)
    assert.equal(m.agyAccountOfExecutor(`agy-${id}`), id)
    assert.equal(m.agyGeminiDirOf('/p/prof', id), `/p/prof/orkest/agy-accounts/${id}/.gemini`)
  }
  for (const a of dirs) for (const b of dirs.filter(x => x !== a)) assert.equal(a.startsWith(b + '/'), false)
})
test('AC-002：反查拒绝邻近前缀、保留 id 与非法后缀', async () => {
  const m = await api()
  const ids = ['agyx', 'agy-', 'agy-default', 'agy-Work', 'agy-../x', 'codex']; assert.ok(ids.length > 0)
  for (const id of ids) assert.equal(m.agyAccountOfExecutor(id), undefined, id)
})
test('AC-002：id 长度 1 / 24 通过，0 / 25 与保留字失败，三种派生入口一致', async () => {
  const m = await api()
  assert.equal(m.agyExecutorIdOf('a'), 'agy-a')
  assert.equal(m.agyExecutorIdOf('a'.repeat(24)), `agy-${'a'.repeat(24)}`)
  const bad = ['', 'a'.repeat(25), 'default', 'A', '../x']; assert.ok(bad.length > 0)
  for (const id of bad) {
    assert.throws(() => m.agyExecutorIdOf(id), /账号|id/u)
    assert.throws(() => m.agyPrivateHomeOf('/p', id), /账号|id/u)
    assert.throws(() => m.agyGeminiDirOf('/p', id), /账号|id/u)
  }
})
