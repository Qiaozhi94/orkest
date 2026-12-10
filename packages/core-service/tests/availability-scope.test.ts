/**
 * F033-CODE-009：校验读组合事实时只看所涉执行器——推荐确认 / handoff 受理把目标组合的执行器传给 `judgeWithRecheck`，
 * 它随 `allowStale` 一起交给读取方；强制重探不带范围。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { executorsOfCombos, judgeWithRecheck } from '../src/availability-check.ts'
import type { ComboFactsOptions } from '../src/dispatch-types.ts'

test('judgeWithRecheck：首读带所涉执行器与 allowStale；将要拒绝时强制重探', async () => {
  const seen: ComboFactsOptions[] = []
  const read = async (options: ComboFactsOptions = {}) => { seen.push(options); return { combos: [], executors: [], waited: false } }
  await judgeWithRecheck(read, () => 'reject', r => r === 'reject', ['codex'])
  assert.deepEqual(seen, [{ allowStale: 600_000, executors: ['codex'] }, { force: true }])
})

test('executorsOfCombos：组合引用 → 去重的执行器 id，解析不出的跳过', () => {
  assert.deepEqual(executorsOfCombos(['codex//gpt-x/', 'codex//gpt-y/high', 'claude-code//haiku/', undefined, '不是组合']), ['codex', 'claude-code'])
})
