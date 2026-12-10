/**
 * F014 T017（spec FR-012；F008 FR-010）——zcode 本机用量（`usage/stats` 7 天，读用户默认库、**不含** Orkest 成员）以结构化事实上报，
 * 注明口径；形状取自 F008 门前探针 Q14 实录（`totalSessions` / `totalTurns` / `totalTokens`）。读不出就不报，不估算。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { localUsageOf } from '../src/probe.ts'

test('usage/stats → 本机用量（7 天、注明不含 Orkest 成员）', () => {
  assert.deepEqual(localUsageOf({ totalSessions: 28, totalTurns: 31, totalTokens: 1017102 }), {
    label: 'zcode 本机用量（默认库，不含 Orkest 成员）', window: '7d', sessions: 28, turns: 31, totalTokens: 1017102,
  })
})

test('形状不对 / 没有任何数值 → 不报', () => {
  assert.equal(localUsageOf(undefined), undefined)
  assert.equal(localUsageOf({ foo: 1 }), undefined)
  assert.deepEqual(localUsageOf({ totalTokens: 5 }), { label: 'zcode 本机用量（默认库，不含 Orkest 成员）', window: '7d', totalTokens: 5 })
})
