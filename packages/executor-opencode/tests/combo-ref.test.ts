/**
 * F007 T012 / FR-009 / AC-007 —— OpenCode 组合的 `combo_ref` 走 F002 FR-010 的纯函数确定性派生：同组合重启前后相同
 * （静默失效第 8 条）；模型原样取 CLI 报告的 `provider/model`，带 `/` 也不与其它组合撞。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { comboRefOf } from '@qiaozhi/orkest-contracts'

import { OPENCODE_EXECUTOR_ID } from '../src/index.ts'

test('同一组合 → 同一 ref（纯函数，无随机成分）', () => {
  const input = { executorId: OPENCODE_EXECUTOR_ID, model: 'opencode-go/deepseek-v4.1-flash', effort: 'high' }
  assert.equal(comboRefOf(input), comboRefOf({ ...input }))
  assert.equal(comboRefOf(input), 'opencode//opencode-go%2Fdeepseek-v4.1-flash/high')
})

test('模型里的 / 被逐段转义：不同组合不撞 ref', () => {
  const a = comboRefOf({ executorId: OPENCODE_EXECUTOR_ID, configId: 'a', model: 'b/c' })
  const b = comboRefOf({ executorId: OPENCODE_EXECUTOR_ID, configId: 'a/b', model: 'c' })
  assert.notEqual(a, b)
})
