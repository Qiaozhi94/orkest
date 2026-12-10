/** F054 T002: stable executor and private home mapping for Codex accounts. */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import * as contracts from '../src/index.ts'

test('F054 FR-001: the default account preserves the codex executor id', () => {
  assert.equal(typeof contracts.codexExecutorIdOf, 'function')
  assert.equal(contracts.codexExecutorIdOf(), 'codex')
  assert.equal(contracts.codexExecutorIdOf('gpt-plus'), 'codex')
  assert.equal(contracts.codexAccountOfExecutor('codex'), 'gpt-plus')
  assert.equal(contracts.codexAccountOfExecutor('codex-gpt-plus'), undefined)
  assert.throws(() => contracts.codexPrivateHomeOf('/profile', 'gpt-plus'), /保留/u)
})

test('F054 FR-001 and DR-001: additional account ids round-trip and derive distinct homes', () => {
  assert.equal(typeof contracts.codexPrivateHomeOf, 'function')
  for (const id of ['gpt-5x', 'a', '0', 'a'.repeat(24)]) {
    const executorId = contracts.codexExecutorIdOf(id)
    assert.equal(executorId, `codex-${id}`)
    assert.equal(contracts.codexAccountOfExecutor(executorId), id)
    assert.equal(contracts.codexPrivateHomeOf('/profile/', id), `/profile/orkest/codex-accounts/${id}`)
  }
  for (const id of ['', 'a'.repeat(25), '-a', 'a-', 'A', '../work', 'a\n', 'a b']) {
    assert.throws(() => contracts.codexExecutorIdOf(id), /账号/u, JSON.stringify(id))
    assert.throws(() => contracts.codexPrivateHomeOf('/profile', id), /账号/u, JSON.stringify(id))
    assert.equal(contracts.codexAccountOfExecutor(`codex-${id}`), undefined, JSON.stringify(id))
  }
  assert.equal(contracts.codexAccountOfExecutor('codexx-work'), undefined)
})

test('F054 FR-001: absent configuration pre-registers gpt-5x and an empty list opts out', () => {
  assert.equal(typeof contracts.codexAccountsOf, 'function')
  assert.deepEqual(contracts.codexAccountsOf(undefined), { accounts: ['gpt-5x'], problems: [] })
  assert.deepEqual(contracts.codexAccountsOf([]), { accounts: [], problems: [] })
  assert.deepEqual(contracts.codexAccountsOf(['work']), { accounts: ['work'], problems: [] })
})

test('F054 FR-001: duplicate, reserved and invalid entries report why and are skipped', () => {
  assert.equal(typeof contracts.codexAccountsOf, 'function')
  const checked = contracts.codexAccountsOf(['work', 'gpt-plus', 'work', 'home', '../other', 123])
  assert.deepEqual(checked.accounts, ['work', 'home'])
  assert.equal(checked.problems.length, 4)
  assert.match(checked.problems[0]!, /保留/u)
  assert.match(checked.problems[1]!, /重复/u)
  assert.match(checked.problems[2]!, /格式/u)
  assert.match(checked.problems[3]!, /字符串/u)
  assert.equal(contracts.codexAccountsOf('work').accounts.length, 0)
  assert.match(contracts.codexAccountsOf('work').problems[0]!, /列表/u)
})

test('F054 FR-002: only fresh private-account authentication authorizes a combo', () => {
  const { codexAccountReason } = contracts
  const ready = { state: 'ready', observedAt: 10 } as const
  assert.equal(codexAccountReason('codex', undefined, 30_010), undefined)
  assert.match(codexAccountReason('codex-work', undefined, 10) ?? '', /尚未验证/u)
  assert.equal(codexAccountReason('codex-work', ready, 30_009), undefined)
  assert.match(codexAccountReason('codex-work', ready, 30_010) ?? '', /已过期/u)
  assert.match(codexAccountReason('codex-work', { ...ready, observedAt: NaN }, 10) ?? '', /已过期/u)
  assert.equal(codexAccountReason('codex-work', { state: 'unavailable', observedAt: 10, reason: '已登出' }, 10), '已登出')
})
