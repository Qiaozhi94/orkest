/**
 * F005 T009 / FR-012 — 推荐派工的目标成员（design §5「目标成员解析」、DQ-011）：与 F003 身份规则同一函数。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { defaultMemberIdOf, numberedMemberIdOf, resolveTarget } from '../src/index.ts'

const ROOM = 'room-1'
const A = 'codex/cli-login/gpt-5-codex/medium'

test('验证 / 并行调研以外 → 该组合的默认成员', () => {
  for (const mode of ['discuss', 'plan', 'implement', 'rework'] as const) {
    assert.equal(resolveTarget({ roomId: ROOM, comboRef: A, mode, recommendationDispatchId: 'rec-1' }), defaultMemberIdOf(ROOM, A), mode)
  }
})

test('验证 / 并行调研 → 以推荐派工为来源的编号成员（第三段取推荐派工 id）', () => {
  for (const mode of ['verify', 'research'] as const) {
    assert.equal(resolveTarget({ roomId: ROOM, comboRef: A, mode, recommendationDispatchId: 'rec-1' }), numberedMemberIdOf(ROOM, A, 'rec-1'), mode)
  }
  assert.notEqual(
    resolveTarget({ roomId: ROOM, comboRef: A, mode: 'verify', recommendationDispatchId: 'rec-1' }),
    resolveTarget({ roomId: ROOM, comboRef: A, mode: 'verify', recommendationDispatchId: 'rec-2' }),
    '两条验证推荐是两个新成员',
  )
})
