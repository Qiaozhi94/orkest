/**
 * F050 验收轨（Phase 0，按 spec / design §8 立红灯）。
 * 验收轨补充假设（实现轨照此实现）：
 * 1. agy-accounts-model.ts 导出 writeAgyAccount({config,edit,servicesAvailable,write,reread?})；返回 {ok,reason?,config?}。
 * 2. write({path,value}) 是 writeSettingsField 的注入 seam；清空 label 用 value: undefined 删除键。
 * 3. edit=add(account)/rename(id?,label)/remove(id)；缺省 rename 不带 id；账号 id 保存后不可改。
 * 4. 写失败时 reread 回读，返回 ok:false 与原因；成功等待运行时推送，输入 config 永不乐观修改。
 * 5. agyDeleteConfirmation({label,executorId,view}) 按该 id 的 inflight 数计算，零执行省去立即中断。
 * 被测模块仅在用例内动态加载；转绿只移除 todo，不改断言。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { load, view, exec } from '../../../tests/support/f050-harness.ts'
import type { ModelApi, AccountsConfig, Edit } from '../../../tests/support/f050-api.ts'


const model = () => load<ModelApi>('packages/core-ui/src/client/views/runtime/agy-accounts-model.ts', ['writeAgyAccount', 'agyDeleteConfirmation'])
async function write(config: AccountsConfig, edit: Edit, servicesAvailable = true) {
  const calls: unknown[] = []
  const before = structuredClone(config)
  const result = await (await model()).writeAgyAccount({ config, edit, servicesAvailable, write: async x => { calls.push(x) } })
  assert.deepEqual(config, before, '写入前后输入值不变，等运行时推送')
  return { calls, result }
}
test('AC-001：缺省改名仅写 label；清空删键，accounts 不动', async () => {
  const config = { label: '原名', accounts: [{ id: 'work', label: '工作号' }] }
  assert.deepEqual((await write(config, { kind: 'rename', label: '私人' })).calls, [{ path: ['label'], value: '私人' }])
  assert.deepEqual((await write(config, { kind: 'rename', label: '' })).calls, [{ path: ['label'], value: undefined }])
})
test('AC-001：额外账号添加、改名、删除都整体写 accounts，不碰 label', async () => {
  const config = { label: '私人', accounts: [{ id: 'work', label: '工作号' }] }
  assert.deepEqual((await write(config, { kind: 'add', account: { id: 'home', label: '家庭' } })).calls, [{ path: ['accounts'], value: [...config.accounts, { id: 'home', label: '家庭' }] }])
  assert.deepEqual((await write(config, { kind: 'rename', id: 'work', label: '新名' })).calls, [{ path: ['accounts'], value: [{ id: 'work', label: '新名' }] }])
  assert.deepEqual((await write(config, { kind: 'remove', id: 'work' })).calls, [{ path: ['accounts'], value: [] }])
})
const badIds = ['work', 'default', 'Work', 'a_b', '', 'a'.repeat(25)]
assert.ok(badIds.length > 0)
for (const id of badIds) test(`AC-001：输入 ${JSON.stringify(id)} 当场拒绝并说明原因、不写入`, async () => {
  const got = await write({ accounts: [{ id: 'work', label: '工作号' }] }, { kind: 'add', account: { id, label: '额外' } })
  assert.deepEqual(got.calls, [])
  assert.equal(got.result.ok, false)
  assert.match(got.result.reason ?? '', /重复|default|字符|格式|长度|24|不能为空/u)
})
test('AC-001：仅服务可用性不同，缺服务只读并写明设置服务不可用', async () => {
  const edit: Edit = { kind: 'add', account: { id: 'work', label: '工作号' } }
  assert.equal((await write({}, edit)).result.ok, true)
  const bad = await write({}, edit, false)
  assert.deepEqual(bad.calls, [])
  assert.equal(bad.result.ok, false)
  assert.match(bad.result.reason ?? '', /设置服务不可用/u)
})
test('AC-001：冲突写入失败后回读，不报告成功、不乐观改表', async () => {
  let reads = 0
  const fresh = { accounts: [{ id: 'other', label: '另一窗口' }] }
  const result = await (await model()).writeAgyAccount({ config: {}, edit: { kind: 'add', account: { id: 'work', label: '工作号' } }, servicesAvailable: true,
    write: async () => { throw new Error('设置冲突') }, reread: async () => { reads += 1; return fresh } })
  assert.equal(result.ok, false)
  assert.match(result.reason ?? '', /冲突/u)
  assert.equal(reads, 1)
  assert.deepEqual(result.config, fresh)
})
test('AC-005：删除确认只数本账号在飞执行，零执行省去中断句', async () => {
  const api = await model()
  const v = view([exec('agy', { inflight: [{ executionId: 'a' }] as never }), exec('agy-work', { inflight: [{ executionId: 'b' }, { executionId: 'c' }] as never })])
  const text = api.agyDeleteConfirmation({ label: '工作号', executorId: 'agy-work', view: v })
  assert.match(text, /2 个执行正在运行.*删除会立即中断/u)
  assert.match(text, /失败/u)
  assert.match(text, /私有目录.*登录态.*保留/u)
  assert.match(text, /同 id 加回/u)
  const empty = api.agyDeleteConfirmation({ label: '工作号', executorId: 'agy-work', view: view([exec('agy-work')]) })
  assert.doesNotMatch(empty, /立即中断/u)
})
