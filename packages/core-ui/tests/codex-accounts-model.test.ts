/** F054 T006 / AC-001：Codex 账号行、编辑与运行时焦点。 */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { test } from 'node:test'

import { loginCommandFor, runtimeFocusOf } from '../src/client/views/runtime/runtime-model.ts'

async function model() {
  const file = new URL('../src/client/views/runtime/codex-accounts-model.ts', import.meta.url)
  assert.ok(existsSync(file), 'Codex 账号行和设置编辑模型尚未实现')
  return import('../src/client/views/runtime/codex-accounts-model.ts')
}

test('F054 AC-001：预登记出现在默认账号之后，显式空列表不显示预登记账号', async () => {
  const { codexAccountRowsOf } = await model()
  const ids = (config: { accounts?: readonly string[] } | undefined) =>
    codexAccountRowsOf(config, []).map(row => [row.accountId, row.executorId, row.isDefault])
  assert.deepEqual(ids(undefined), [['gpt-plus', 'codex', true], ['gpt-5x', 'codex-gpt-5x', false]])
  assert.deepEqual(ids({ accounts: [] }), [['gpt-plus', 'codex', true]])
  assert.deepEqual(ids({ accounts: ['work', 'home'] }), [['gpt-plus', 'codex', true], ['work', 'codex-work', false], ['home', 'codex-home', false]])
})

test('F054 AC-001：选中账号使用自己的登录状态与不可用原因', async () => {
  const { codexAccountRowsOf } = await model()
  const rows = codexAccountRowsOf({ accounts: ['work', 'home'] }, [
    { executorId: 'codex-home', online: false, reason: '私有目录校验失败' },
    { executorId: 'codex', online: true, auth: { mode: 'cli_login', state: 'signed_in' } },
    { executorId: 'codex-work', online: false, auth: { mode: 'cli_login', state: 'signed_out' } },
    { executorId: 'agy', online: true },
  ])
  assert.deepEqual(rows.map(row => row.accountId), ['gpt-plus', 'work', 'home'])
  assert.equal(rows.find(row => row.accountId === 'work')?.state, 'signed_out')
  assert.equal(rows.find(row => row.accountId === 'home')?.reason, '私有目录校验失败')
  assert.notEqual(rows.find(row => row.accountId === 'home')?.state, 'signed_out')
})

test('F054 AC-001：增删仅重算额外账号配置，保留顺序、预登记和原始设置值', async () => {
  const { codexAccountEditOf } = await model()
  assert.deepEqual(codexAccountEditOf(undefined, { kind: 'add', accountId: 'work' }), { ok: true, accounts: ['gpt-5x', 'work'] })
  const config = { accounts: Object.freeze(['work', 'home']) }
  assert.deepEqual(codexAccountEditOf(config, { kind: 'remove', accountId: 'work' }), { ok: true, accounts: ['home'] })
  assert.deepEqual(config.accounts, ['work', 'home'])
  assert.deepEqual(codexAccountEditOf(undefined, { kind: 'remove', accountId: 'gpt-5x' }), { ok: true, accounts: [] })
})

test('F054 AC-001：无效、重复 ID 和移除默认账号须给原因并拒绝改动', async () => {
  const { codexAccountEditOf } = await model()
  const config = { accounts: ['work'] }
  for (const accountId of ['work', 'gpt-plus', '-invalid', 'invalid-', '../home', 'Work', '']) {
    const edit = codexAccountEditOf(config, { kind: 'add', accountId })
    assert.equal(edit.ok, false, accountId)
    assert.ok(!edit.ok && edit.reason.length > 0, accountId)
  }
  const remove = codexAccountEditOf(config, { kind: 'remove', accountId: 'gpt-plus' })
  assert.equal(remove.ok, false)
  assert.ok(!remove.ok && remove.reason.length > 0)
  assert.deepEqual(config.accounts, ['work'])
})

test('F054 AC-001：额外账号共用 Codex tab，回到所选执行器且不退回默认 CLI 登录命令', () => {
  assert.deepEqual(runtimeFocusOf('codex-work'), { tab: 'codex', executorId: 'codex-work' })
  assert.deepEqual(runtimeFocusOf('codex'), { tab: 'codex', executorId: 'codex' })
  assert.equal(loginCommandFor('codex-work', '/bin/codex', '/profile'), undefined)
})
